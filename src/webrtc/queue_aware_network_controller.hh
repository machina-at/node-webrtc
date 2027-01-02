/* Copyright (c) 2027 The node-webrtc project authors. All rights reserved.
 *
 * Use of this source code is governed by a BSD-style license that can be found
 * in the LICENSE.md file in the root of the source tree. All contributing
 * project authors may be found in the AUTHORS file in the root of the source
 * tree.
 */
#pragma once

#include <memory>

#include <webrtc/api/transport/network_control.h>

namespace node_webrtc {

// GoogCC lowers the send rate whenever packets start to arrive later than
// they were sent apart, which a path with jitter (Wi-Fi, cellular) does all
// the time without being congested. This wraps the controllers of `factory` so
// that delay only lowers the rate while a queue is actually standing on the
// path; see queue_aware_network_controller.cc.
std::unique_ptr<webrtc::NetworkControllerFactoryInterface>
CreateQueueAwareNetworkControllerFactory(
    std::unique_ptr<webrtc::NetworkControllerFactoryInterface> factory);

} // namespace node_webrtc
