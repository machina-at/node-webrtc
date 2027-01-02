"use strict";

// require('child_process').spawnSync('pause', {shell: true, stdio: 'inherit'});
//
require("./addicecandidate");
require("./closing-data-channel");
require("./closing-peer-connection");
require("./connect");
require("./create-offer");
require("./custom-settings"); // Seems a little slow...
require("./data-channel-fixes");
require("./dcsctp-congestion-control");
require("./data-channel-sid-reuse");
require("./dcsctp-tail-loss-probe");
require("./eventtarget");
require("./destructor");
require("./fd-setsize");
require("./get-configuration");
require("./get-settings");
require("./i420helpers");
require("./iceservers");
require("./mediastream");
require("./multiconnect"); // Seems a little slow...
require("./network-and-config");
require("./connect-bound");
require("./constructor-failure");
require("./pass-interface-to-method");
require("./remote-data-channel-gc");
require("./rollback");
require("./rtcaudiosink");
require("./rtcaudiosource");
require("./rtcdatachannel");
require("./rtcdtlstransport");
require("./rtcrtpreceiver");
require("./rtp-sender-set-parameters");
require("./rtcrtpsender");
require("./rtcvideosink");
require("./rtcvideosource");
require("./rtcvideosource-playout-delay");
require("./queue-aware-bandwidth");
require("./send-arraybuffer");
require("./sessiondesc");
