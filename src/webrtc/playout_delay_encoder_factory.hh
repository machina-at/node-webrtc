/* Copyright (c) 2026 The node-webrtc project authors. All rights reserved.
 *
 * Use of this source code is governed by a BSD-style license that can be found
 * in the LICENSE.md file in the root of the source tree. All contributing
 * project authors may be found in the AUTHORS file in the root of the source
 * tree.
 */
#pragma once

#include <cstdint>
#include <memory>
#include <optional>

#include <webrtc/api/video_codecs/video_encoder_factory.h>

namespace node_webrtc {

// The playout-delay RTP header extension carries 12 bits in units of 10 ms.
constexpr int kMaxPlayoutDelayMs = 40950;

// An encoder is not told which source its frames come from, so the source
// writes its playout delay into VideoFrame::id(), which node-webrtc does not
// use for anything else. 0 (VideoFrame::kNotSetId) means "not specified".
uint16_t PlayoutDelayToFrameId(std::optional<int> delayMs);

// Wraps the encoders of `factory` so that every encoded image asks the
// receiver for the playout delay found in the id of the frame it came from.
std::unique_ptr<webrtc::VideoEncoderFactory> CreatePlayoutDelayEncoderFactory(
    std::unique_ptr<webrtc::VideoEncoderFactory> factory);

} // namespace node_webrtc
