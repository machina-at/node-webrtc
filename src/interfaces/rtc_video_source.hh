/* Copyright (c) 2019 The node-webrtc project authors. All rights reserved.
 *
 * Use of this source code is governed by a BSD-style license that can be found
 * in the LICENSE.md file in the root of the source tree. All contributing
 * project authors may be found in the AUTHORS file in the root of the source
 * tree.
 */
#pragma once

#include <memory>

#include <optional>
#include <node-addon-api/napi.h>
#include <webrtc/api/media_stream_interface.h>
#include <webrtc/api/scoped_refptr.h>
#include <webrtc/api/video/adapted_video_track_source.h>

#include "src/dictionaries/node_webrtc/rtc_video_source_init.hh"
#include "src/interfaces/media_stream_track.hh"
#include "src/interfaces/rtc_peer_connection/peer_connection_factory.hh"
#include "src/node/wrap.hh"

namespace webrtc {
class VideoFrame;
}

namespace node_webrtc {

class RTCVideoTrackSource : public webrtc::AdaptedVideoTrackSource {
public:
  RTCVideoTrackSource() : _is_screencast(false) {}

  RTCVideoTrackSource(const bool is_screencast,
                      const std::optional<bool> needs_denoising)
      : _is_screencast(is_screencast), _needs_denoising(needs_denoising) {}

  ~RTCVideoTrackSource() override {
    PeerConnectionFactory::Release();
    _factory = nullptr;
  }

  RTCVideoTrackSource(const RTCVideoTrackSource &) = delete;
  RTCVideoTrackSource(RTCVideoTrackSource &&) = delete;
  RTCVideoTrackSource &operator=(const RTCVideoTrackSource &) = delete;
  RTCVideoTrackSource &operator=(RTCVideoTrackSource &&) = delete;

  SourceState state() const override {
    return webrtc::MediaSourceInterface::SourceState::kLive;
  }

  bool remote() const override { return false; }

  bool is_screencast() const override { return _is_screencast; }

  std::optional<bool> needs_denoising() const override {
    return _needs_denoising;
  }

  void PushFrame(const webrtc::VideoFrame &frame) { this->OnFrame(frame); }

private:
  PeerConnectionFactory *_factory = PeerConnectionFactory::GetOrCreateDefault();
  const bool _is_screencast;
  const std::optional<bool> _needs_denoising;
};

class RTCVideoSource : public Napi::ObjectWrap<RTCVideoSource> {
public:
  explicit RTCVideoSource(const Napi::CallbackInfo &);

  static void Init(Napi::Env, Napi::Object);

private:
  static Napi::FunctionReference &constructor();

  Napi::Value New(const Napi::CallbackInfo &);

  Napi::Value GetIsScreencast(const Napi::CallbackInfo &);
  Napi::Value GetNeedsDenoising(const Napi::CallbackInfo &);
  Napi::Value GetPlayoutDelay(const Napi::CallbackInfo &);
  void SetPlayoutDelay(const Napi::CallbackInfo &, const Napi::Value &);

  Napi::Value CreateTrack(const Napi::CallbackInfo &);
  Napi::Value OnFrame(const Napi::CallbackInfo &);

  webrtc::scoped_refptr<RTCVideoTrackSource> _source;
  std::optional<int> _playoutDelay;
  OwnedWrap<MediaStreamTrack> _track_wrap;
};

} // namespace node_webrtc
