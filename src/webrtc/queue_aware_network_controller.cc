/* Copyright (c) 2027 The node-webrtc project authors. All rights reserved.
 *
 * Use of this source code is governed by a BSD-style license that can be found
 * in the LICENSE.md file in the root of the source tree. All contributing
 * project authors may be found in the AUTHORS file in the root of the source
 * tree.
 */
#include "src/webrtc/queue_aware_network_controller.hh"

#include <algorithm>
#include <cstddef>
#include <deque>
#include <optional>
#include <utility>

#include <webrtc/api/units/data_rate.h>
#include <webrtc/api/units/data_size.h>
#include <webrtc/api/units/time_delta.h>
#include <webrtc/api/units/timestamp.h>

namespace node_webrtc {

namespace {

// CoDel (RFC 8289) tells a standing queue from a burst by how long the delay
// stays above a target: behind a standing queue every packet is late for a
// whole interval, while jitter lets some packets through on time. The target is
// 5 % of the interval, as in the RFC. The interval has to outlast the stalls of
// a wireless path (up to about 400 ms).
constexpr webrtc::TimeDelta kInterval = webrtc::TimeDelta::Millis(500);
constexpr webrtc::TimeDelta kTarget = kInterval / 20;
// How long the delay without a queue stays valid; the same as the min_rtt
// filter of BBR.
constexpr webrtc::TimeDelta kBaseWindow = webrtc::TimeDelta::Seconds(10);
// Above this ratio, loss means that a short buffer overflows; the same as the
// loss threshold of BBRv3.
constexpr double kHighLoss = 0.02;
// One packet lost out of fewer than this is no evidence of such a ratio.
constexpr size_t kMinPackets = 50;

// The smallest value seen during the last `window`.
class WindowedMin {
public:
  explicit WindowedMin(webrtc::TimeDelta window) : _window(window) {}

  void Add(webrtc::Timestamp at, webrtc::TimeDelta value) {
    while (!_values.empty() && _values.back().second >= value) {
      _values.pop_back();
    }
    _values.emplace_back(at, value);
    while (_values.front().first < at - _window) {
      _values.pop_front();
    }
  }

  webrtc::TimeDelta Get() const { return _values.front().second; }
  void Clear() { _values.clear(); }

private:
  webrtc::TimeDelta _window;
  std::deque<std::pair<webrtc::Timestamp, webrtc::TimeDelta>> _values;
};

class QueueAwareNetworkController : public webrtc::NetworkControllerInterface {
public:
  QueueAwareNetworkController(
      std::unique_ptr<webrtc::NetworkControllerInterface> inner,
      webrtc::TargetRateConstraints constraints)
      : _inner(std::move(inner)), _constraints(constraints) {}

  webrtc::NetworkControlUpdate
  OnNetworkAvailability(webrtc::NetworkAvailability msg) override {
    return Watch(_inner->OnNetworkAvailability(msg));
  }

  webrtc::NetworkControlUpdate
  OnNetworkRouteChange(webrtc::NetworkRouteChange msg) override {
    _late_since.reset();
    _base.Clear();
    _packets.clear();
    _lost = 0;
    _received = webrtc::DataSize::Zero();
    _congested_at = webrtc::Timestamp::MinusInfinity();
    _floor.reset();
    _target.reset();
    _constraints = msg.constraints;
    return Watch(_inner->OnNetworkRouteChange(msg));
  }

  webrtc::NetworkControlUpdate
  OnProcessInterval(webrtc::ProcessInterval msg) override {
    return Watch(_inner->OnProcessInterval(msg));
  }

  webrtc::NetworkControlUpdate
  OnRemoteBitrateReport(webrtc::RemoteBitrateReport msg) override {
    return Watch(_inner->OnRemoteBitrateReport(msg));
  }

  webrtc::NetworkControlUpdate
  OnRoundTripTimeUpdate(webrtc::RoundTripTimeUpdate msg) override {
    return Watch(_inner->OnRoundTripTimeUpdate(msg));
  }

  webrtc::NetworkControlUpdate OnSentPacket(webrtc::SentPacket msg) override {
    return Watch(_inner->OnSentPacket(msg));
  }

  webrtc::NetworkControlUpdate
  OnReceivedPacket(webrtc::ReceivedPacket msg) override {
    return Watch(_inner->OnReceivedPacket(msg));
  }

  webrtc::NetworkControlUpdate
  OnStreamsConfig(webrtc::StreamsConfig msg) override {
    return Watch(_inner->OnStreamsConfig(msg));
  }

  webrtc::NetworkControlUpdate
  OnTargetRateConstraints(webrtc::TargetRateConstraints msg) override {
    _constraints = msg;
    return Watch(_inner->OnTargetRateConstraints(WithFloor(msg)));
  }

  webrtc::NetworkControlUpdate
  OnTransportLossReport(webrtc::TransportLossReport msg) override {
    return Watch(_inner->OnTransportLossReport(msg));
  }

  webrtc::NetworkControlUpdate
  OnTransportPacketsFeedback(webrtc::TransportPacketsFeedback msg) override {
    Observe(msg);
    auto floor = NextFloor(msg.feedback_time);
    if (floor == _floor) {
      return Watch(_inner->OnTransportPacketsFeedback(msg));
    }
    _floor = floor;
    auto constraints = WithFloor(_constraints);
    constraints.at_time = msg.feedback_time;
    // A starting rate would restart the estimate from there.
    constraints.starting_rate.reset();
    auto update = _inner->OnTargetRateConstraints(constraints);
    return Watch(
        Merge(std::move(update), _inner->OnTransportPacketsFeedback(msg)));
  }

  webrtc::NetworkControlUpdate
  OnNetworkStateEstimate(webrtc::NetworkStateEstimate msg) override {
    return Watch(_inner->OnNetworkStateEstimate(msg));
  }

  bool SupportsEcnAdaptation() const override {
    return _inner->SupportsEcnAdaptation();
  }

private:
  struct Packet {
    webrtc::Timestamp at;
    bool lost;
    webrtc::DataSize received;
  };

  void Observe(const webrtc::TransportPacketsFeedback &msg) {
    auto now = msg.feedback_time;
    for (const auto &packet : msg.packet_feedbacks) {
      if (!packet.sent_packet.send_time.IsFinite()) {
        continue;
      }
      bool lost = !packet.IsReceived();
      auto received = lost ? webrtc::DataSize::Zero() : packet.sent_packet.size;
      _packets.push_back({now, lost, received});
      _lost += lost ? 1 : 0;
      _received += received;
      if (!lost) {
        // The clocks differ by a constant, which the base delay contains too.
        auto delay = packet.receive_time - packet.sent_packet.send_time;
        _base.Add(now, delay);
        if (delay - _base.Get() <= kTarget) {
          _late_since.reset();
        } else if (!_late_since) {
          _late_since = now;
        }
      }
    }
    if (msg.data_in_flight.IsZero()) {
      // Everything sent has arrived, so the queue is empty.
      _late_since.reset();
    }
    while (!_packets.empty() && _packets.front().at < now - kInterval) {
      _lost -= _packets.front().lost ? 1 : 0;
      _received -= _packets.front().received;
      _packets.pop_front();
    }
  }

  bool Congested(webrtc::Timestamp now) const {
    return (_late_since && now - *_late_since >= kInterval) ||
           _lost > kHighLoss * static_cast<double>(
                                   std::max(_packets.size(), kMinPackets));
  }

  // While no queue is standing, the rate reached so far is kept, and doubles
  // every interval as long as packets are waiting to be sent (slow start).
  // Once there is a queue, GoogCC decides alone until it has drained. What got
  // through meanwhile is the capacity of the path, so slow start ends there.
  std::optional<webrtc::DataRate> NextFloor(webrtc::Timestamp now) {
    if (Congested(now)) {
      if (_bandwidth_limited) {
        _capacity = _received / kInterval;
        _congested_at = now;
      }
      return std::nullopt;
    }
    auto floor = std::max(_floor, _target);
    if (!floor || !_bandwidth_limited) {
      _raised_at = now;
      return floor;
    }
    if (now - _raised_at < kInterval) {
      return floor;
    }
    _raised_at = now;
    auto raised = *floor * 2;
    if (now - _congested_at < kBaseWindow) {
      raised = std::min(raised, _capacity);
    }
    return std::max(*floor, raised);
  }

  webrtc::TargetRateConstraints
  WithFloor(webrtc::TargetRateConstraints constraints) const {
    if (_floor) {
      auto floor = constraints.max_data_rate
                       ? std::min(*_floor, *constraints.max_data_rate)
                       : *_floor;
      constraints.min_data_rate =
          std::max(floor, constraints.min_data_rate.value_or(floor));
    }
    return constraints;
  }

  webrtc::NetworkControlUpdate Watch(webrtc::NetworkControlUpdate update) {
    if (update.target_rate) {
      _target = update.target_rate->target_rate;
      _bandwidth_limited = update.target_rate->is_bandwidth_limited;
    }
    return update;
  }

  static webrtc::NetworkControlUpdate
  Merge(webrtc::NetworkControlUpdate first,
        webrtc::NetworkControlUpdate second) {
    if (!second.congestion_window) {
      second.congestion_window = first.congestion_window;
    }
    if (!second.pacer_config) {
      second.pacer_config = first.pacer_config;
    }
    if (!second.target_rate) {
      second.target_rate = first.target_rate;
    }
    second.probe_cluster_configs.insert(second.probe_cluster_configs.begin(),
                                        first.probe_cluster_configs.begin(),
                                        first.probe_cluster_configs.end());
    return second;
  }

  std::unique_ptr<webrtc::NetworkControllerInterface> _inner;
  webrtc::TargetRateConstraints _constraints;
  std::optional<webrtc::DataRate> _target;
  std::optional<webrtc::DataRate> _floor;
  std::optional<webrtc::Timestamp> _late_since;
  WindowedMin _base{kBaseWindow};
  std::deque<Packet> _packets;
  int _lost = 0;
  webrtc::DataSize _received = webrtc::DataSize::Zero();
  webrtc::DataRate _capacity = webrtc::DataRate::PlusInfinity();
  webrtc::Timestamp _congested_at = webrtc::Timestamp::MinusInfinity();
  webrtc::Timestamp _raised_at = webrtc::Timestamp::MinusInfinity();
  bool _bandwidth_limited = false;
};

class QueueAwareNetworkControllerFactory
    : public webrtc::NetworkControllerFactoryInterface {
public:
  explicit QueueAwareNetworkControllerFactory(
      std::unique_ptr<webrtc::NetworkControllerFactoryInterface> factory)
      : _factory(std::move(factory)) {}

  std::unique_ptr<webrtc::NetworkControllerInterface>
  Create(webrtc::NetworkControllerConfig config) override {
    auto constraints = config.constraints;
    auto inner = _factory->Create(std::move(config));
    return std::make_unique<QueueAwareNetworkController>(std::move(inner),
                                                         constraints);
  }

  webrtc::TimeDelta GetProcessInterval() const override {
    return _factory->GetProcessInterval();
  }

private:
  std::unique_ptr<webrtc::NetworkControllerFactoryInterface> _factory;
};

} // namespace

std::unique_ptr<webrtc::NetworkControllerFactoryInterface>
CreateQueueAwareNetworkControllerFactory(
    std::unique_ptr<webrtc::NetworkControllerFactoryInterface> factory) {
  return std::make_unique<QueueAwareNetworkControllerFactory>(
      std::move(factory));
}

} // namespace node_webrtc
