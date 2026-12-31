/* Copyright (c) 2026 The node-webrtc project authors. All rights reserved.
 *
 * Use of this source code is governed by a BSD-style license that can be found
 * in the LICENSE.md file in the root of the source tree. All contributing
 * project authors may be found in the AUTHORS file in the root of the source
 * tree.
 */
#include "src/webrtc/playout_delay_encoder_factory.hh"

#include <string>
#include <utility>
#include <vector>

#include <webrtc/api/environment/environment.h>
#include <webrtc/api/units/time_delta.h>
#include <webrtc/api/video/encoded_image.h>
#include <webrtc/api/video/video_frame.h>
#include <webrtc/api/video/video_timing.h>
#include <webrtc/api/video_codecs/sdp_video_format.h>
#include <webrtc/api/video_codecs/video_encoder.h>

namespace node_webrtc {

namespace {

constexpr int kUnitMs = 10;

std::optional<webrtc::VideoPlayoutDelay> FrameIdToPlayoutDelay(uint16_t id) {
  if (id == webrtc::VideoFrame::kNotSetId) {
    return std::nullopt;
  }
  auto delay = webrtc::TimeDelta::Millis((id - 1) * kUnitMs);
  return webrtc::VideoPlayoutDelay(delay, delay);
}

// Encode(), the callbacks and the setters all run on the encoder queue.
class PlayoutDelayEncoder : public webrtc::VideoEncoder,
                            public webrtc::EncodedImageCallback {
public:
  explicit PlayoutDelayEncoder(std::unique_ptr<webrtc::VideoEncoder> encoder)
      : _encoder(std::move(encoder)) {}

  void SetFecControllerOverride(
      webrtc::FecControllerOverride *fecControllerOverride) override {
    _encoder->SetFecControllerOverride(fecControllerOverride);
  }

  int InitEncode(const webrtc::VideoCodec *codec,
                 const webrtc::VideoEncoder::Settings &settings) override {
    return _encoder->InitEncode(codec, settings);
  }

  int32_t RegisterEncodeCompleteCallback(
      webrtc::EncodedImageCallback *callback) override {
    _callback = callback;
    return _encoder->RegisterEncodeCompleteCallback(callback ? this : nullptr);
  }

  int32_t Release() override { return _encoder->Release(); }

  int32_t
  Encode(const webrtc::VideoFrame &frame,
         const std::vector<webrtc::VideoFrameType> *frameTypes) override {
    _playoutDelay = FrameIdToPlayoutDelay(frame.id());
    return _encoder->Encode(frame, frameTypes);
  }

  void SetRates(const RateControlParameters &parameters) override {
    _encoder->SetRates(parameters);
  }

  void OnPacketLossRateUpdate(float packetLossRate) override {
    _encoder->OnPacketLossRateUpdate(packetLossRate);
  }

  void OnRttUpdate(int64_t rttMs) override { _encoder->OnRttUpdate(rttMs); }

  void OnLossNotification(const LossNotification &lossNotification) override {
    _encoder->OnLossNotification(lossNotification);
  }

  EncoderInfo GetEncoderInfo() const override {
    return _encoder->GetEncoderInfo();
  }

  Result
  OnEncodedImage(const webrtc::EncodedImage &image,
                 const webrtc::CodecSpecificInfo *codecSpecificInfo) override {
    if (!_playoutDelay) {
      return _callback->OnEncodedImage(image, codecSpecificInfo);
    }
    // Copies the metadata only; the encoded bytes are reference counted.
    webrtc::EncodedImage delayed(image);
    delayed.SetPlayoutDelay(_playoutDelay);
    return _callback->OnEncodedImage(delayed, codecSpecificInfo);
  }

  void OnFrameDropped(uint32_t rtpTimestamp, int spatialId,
                      bool isEndOfTemporalUnit) override {
    _callback->OnFrameDropped(rtpTimestamp, spatialId, isEndOfTemporalUnit);
  }

private:
  std::unique_ptr<webrtc::VideoEncoder> _encoder;
  webrtc::EncodedImageCallback *_callback = nullptr;
  std::optional<webrtc::VideoPlayoutDelay> _playoutDelay;
};

class PlayoutDelayEncoderFactory : public webrtc::VideoEncoderFactory {
public:
  explicit PlayoutDelayEncoderFactory(
      std::unique_ptr<webrtc::VideoEncoderFactory> factory)
      : _factory(std::move(factory)) {}

  std::vector<webrtc::SdpVideoFormat> GetSupportedFormats() const override {
    return _factory->GetSupportedFormats();
  }

  std::vector<webrtc::SdpVideoFormat> GetImplementations() const override {
    return _factory->GetImplementations();
  }

  CodecSupport
  QueryCodecSupport(const webrtc::SdpVideoFormat &format,
                    std::optional<std::string> scalabilityMode,
                    std::optional<webrtc::Resolution> resolution) const override {
    return _factory->QueryCodecSupport(format, std::move(scalabilityMode),
                                       resolution);
  }

  std::unique_ptr<webrtc::VideoEncoder>
  Create(const webrtc::Environment &env,
         const webrtc::SdpVideoFormat &format) override {
    auto encoder = _factory->Create(env, format);
    if (!encoder) {
      return nullptr;
    }
    return std::make_unique<PlayoutDelayEncoder>(std::move(encoder));
  }

  std::unique_ptr<EncoderSelectorInterface>
  GetEncoderSelector() const override {
    return _factory->GetEncoderSelector();
  }

private:
  std::unique_ptr<webrtc::VideoEncoderFactory> _factory;
};

} // namespace

uint16_t PlayoutDelayToFrameId(std::optional<int> delayMs) {
  if (!delayMs) {
    return webrtc::VideoFrame::kNotSetId;
  }
  return static_cast<uint16_t>((*delayMs + kUnitMs / 2) / kUnitMs + 1);
}

std::unique_ptr<webrtc::VideoEncoderFactory> CreatePlayoutDelayEncoderFactory(
    std::unique_ptr<webrtc::VideoEncoderFactory> factory) {
  return std::make_unique<PlayoutDelayEncoderFactory>(std::move(factory));
}

} // namespace node_webrtc
