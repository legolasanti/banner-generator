/* =========================================================================
   video-frame.js — the browser half of Norsk Tipping video (see lib/video.js).

     BannerVideo.upload(file, onProgress)  → { promise, abort }
         POST /api/video with upload progress. The server answers with the
         master: { id, url, width, height, duration, trimmed, … }.

     BannerVideo.render(root, type, data)   → renderBanner() for the preview,
         keeping a playing video playing across re-renders.

     BannerVideo.frameGrabber(url)          → { ready, grab(t), destroy() }
         Seeks a hidden <video> of the master and draws the frame at t seconds
         into a full-size JPEG — the still the banner shows before the video
         plays, and the photo of a PNG/JPEG download. Requests coming in faster
         than frames can be decoded (dragging the slider) collapse into the
         latest one, so the still always ends on the frame the slider stops at.

   Plain global script, like the rest of the builder.
   ========================================================================= */
(function (global) {
  "use strict";

  var VIDEO_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i;

  function isVideoFile(file) {
    return !!file && (/^video\//.test(file.type || "") || VIDEO_EXT_RE.test(file.name || ""));
  }

  function upload(file, onProgress) {
    var xhr = new XMLHttpRequest();
    var promise = new Promise(function (resolve, reject) {
      xhr.open("POST", "/api/video");
      xhr.responseType = "json";
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total, "upload");
      };
      // Everything is sent; ffmpeg is working now.
      xhr.upload.onload = function () {
        if (onProgress) onProgress(1, "processing");
      };
      xhr.onload = function () {
        var body = xhr.response || {};
        if (xhr.status >= 200 && xhr.status < 300 && body.id) resolve(body);
        else reject(new Error(body.error || "Kunne ikke laste opp videoen (" + xhr.status + ")"));
      };
      xhr.onerror = function () {
        reject(new Error("Opplastingen ble brutt. Sjekk nettverket og prøv igjen."));
      };
      xhr.onabort = function () {
        var err = new Error("Avbrutt");
        err.aborted = true;
        reject(err);
      };
      var fd = new FormData();
      fd.append("video", file, file.name || "video.mp4");
      xhr.send(fd);
    });
    return {
      promise: promise,
      abort: function () {
        xhr.abort();
      },
    };
  }

  function once(target, ok, fail) {
    return new Promise(function (resolve, reject) {
      function done(e) {
        target.removeEventListener(ok, done);
        target.removeEventListener(fail, bad);
        resolve(e);
      }
      function bad() {
        target.removeEventListener(ok, done);
        target.removeEventListener(fail, bad);
        reject(new Error("Nettleseren kunne ikke lese videoen"));
      }
      target.addEventListener(ok, done);
      target.addEventListener(fail, bad);
    });
  }

  function frameGrabber(url) {
    var video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.setAttribute("aria-hidden", "true");
    // In the document but out of sight: Safari only decodes frames for a video
    // that is attached.
    video.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
    document.body.appendChild(video);
    var ready = once(video, "loadeddata", "error");
    video.src = url;

    var busy = false;
    var wanted = null;
    var waiters = [];

    function draw() {
      var canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      var dataUrl = canvas.toDataURL("image/jpeg", 0.92);
      return new Promise(function (resolve, reject) {
        canvas.toBlob(
          function (blob) {
            if (blob) resolve({ blob: blob, dataUrl: dataUrl, time: video.currentTime });
            else reject(new Error("Kunne ikke lage stillbilde fra videoen"));
          },
          "image/jpeg",
          0.92
        );
      });
    }

    function seek(t) {
      // Already there (the first frame, or the same spot twice): no seeked event
      // would come, so draw straight away.
      if (Math.abs(video.currentTime - t) < 0.001 && video.readyState >= 2) return Promise.resolve();
      var arrived = once(video, "seeked", "error");
      video.currentTime = t;
      return arrived;
    }

    function pump() {
      if (busy || wanted === null) return;
      busy = true;
      var t = wanted;
      wanted = null;
      ready
        .then(function () {
          return seek(Math.max(0, Math.min(t, (video.duration || t) - 0.05)));
        })
        .then(draw)
        .then(
          function (frame) {
            busy = false;
            // A newer request arrived meanwhile: this frame is already stale.
            if (wanted !== null) return pump();
            var list = waiters;
            waiters = [];
            list.forEach(function (w) { w.resolve(frame); });
          },
          function (err) {
            busy = false;
            var list = waiters;
            waiters = [];
            list.forEach(function (w) { w.reject(err); });
          }
        );
    }

    return {
      ready: ready,
      grab: function (t) {
        wanted = Number(t) || 0;
        return new Promise(function (resolve, reject) {
          waiters.push({ resolve: resolve, reject: reject });
          pump();
        });
      },
      destroy: function () {
        waiters = [];
        wanted = null;
        video.removeAttribute("src");
        video.load();
        if (video.parentNode) video.parentNode.removeChild(video);
      },
    };
  }

  // Show a video only once it actually plays, so a slow start or a refused
  // autoplay leaves the still in place instead of a black box. Readers who ask
  // for less motion keep the still. Same rule as VIDEO_START in lib/html5.js.
  function start(video) {
    if (global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      video.removeAttribute("autoplay");
      video.pause();
      return;
    }
    video.muted = true;
    video.addEventListener("playing", function () {
      video.classList.add("is-playing");
    });
    var p = video.play && video.play();
    if (p && p.catch) p.catch(function () { /* autoplay refused: the still stays */ });
  }

  /**
   * renderBanner() for the live preview. The preview re-renders on every
   * keystroke, and a fresh <video> would restart (and flash the still) each
   * time, so a running video with the same source is carried over into the new
   * markup, with the new framing.
   */
  function render(root, type, data) {
    if (!root) return; // no preview card for this format (yet)
    var running = root.querySelector("video.bn__video");
    global.renderBanner(root, type, data);
    var fresh = root.querySelector("video.bn__video");
    if (!fresh) return;
    if (running && running.getAttribute("src") === fresh.getAttribute("src")) {
      running.setAttribute("style", fresh.getAttribute("style") || "");
      fresh.parentNode.replaceChild(running, fresh);
    } else {
      start(fresh);
    }
  }

  global.BannerVideo = { upload: upload, frameGrabber: frameGrabber, isVideoFile: isVideoFile, render: render };
})(window);
