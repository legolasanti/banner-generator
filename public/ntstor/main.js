/* =========================================================================
   ntstor/main.js — the Norsk Tipping Storformat workspace (980×400 / 980×600):
   owns the state, wires the form (panel.js) to the live ad (stage.js), runs
   the uploads and the export. Built the first time it is opened; the work in
   progress survives a reload (localStorage — only references to uploaded
   files, so it stays small).

   Uploads, video probing and poster frames are the Artikkelpuff's
   (puff/media.js): same store on the server, same rules.
   ========================================================================= */
(function () {
  "use strict";

  var NTSTOR = (window.NTSTOR = window.NTSTOR || {});
  var Ad = window.NtStor;
  var M = window.PUFF.media;
  var util = window.WPE.util;
  var h = util.h;
  var STORAGE_KEY = "ntstor:v1";
  var POSTER_DELAY_MS = 350;
  var CUSTOM = "custom";

  // Used until /api/settings answers (and if it never does).
  var FALLBACK_PRESETS = [
    { id: "vikinglotto", label: "Vikinglotto", vinnersjanse: "Vinnersjanse 1.premie 1:61 mill. per rekke" },
    { id: "eurojackpot", label: "Eurojackpot", vinnersjanse: "Vinnersjanse 1.premie 1:140 mill. per rekke" },
    { id: "lotto", label: "Lotto", vinnersjanse: "Vinnersjanse 1.premie 1:5,4 mill. per rekke" },
    { id: "sport", label: "Sport (ingen vinnersjanse)", vinnersjanse: "" },
  ];

  var state = {
    doc: Ad.emptyDoc(FALLBACK_PRESETS[0]),
    filename: "",
    outputType: "html",
    format: "png",
    busyStories: [null, null],
    busy: false,
    presets: FALLBACK_PRESETS,
    ageText: Ad.DEFAULT_AGE,
    ageIcon: "",
    // KB ceilings from Innstillinger: per format label, and the default.
    limits: { byLabel: {}, def: 200 },
    limitKb: 200,
  };
  var built = false;
  var restored = false;
  var panel = null;
  var stage = null;
  var spec = null;
  var fit = null;
  var uploadSeq = [0, 0];

  // ---- persistence -------------------------------------------------------------
  function save() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ doc: state.doc, filename: state.filename, outputType: state.outputType, format: state.format })
      );
    } catch (e) {
      /* private mode or full storage: the work simply does not survive a reload */
    }
  }

  function restore() {
    try {
      var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (!saved) return;
      state.doc = Ad.normalizeDoc(saved.doc);
      state.filename = typeof saved.filename === "string" ? saved.filename : "";
      state.outputType = saved.outputType === "image" ? "image" : "html";
      state.format = ["png", "jpeg", "auto"].indexOf(saved.format) !== -1 ? saved.format : "png";
      restored = true;
    } catch (e) {
      /* a damaged entry starts the builder empty */
    }
  }

  /** Game presets, the 18+ wording and a custom mark, from Innstillinger. */
  function loadSettings() {
    return fetch("/api/settings")
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (s) {
        if (!s) return;
        if (Array.isArray(s.gamePresets) && s.gamePresets.length) state.presets = s.gamePresets;
        state.ageText = (s.staticBadges && s.staticBadges.ageBadgeText) || Ad.DEFAULT_AGE;
        state.ageIcon = s.ageIcon && s.ageIcon.path ? s.ageIcon.path + (s.ageIcon.version ? "?v=" + s.ageIcon.version : "") : "";
        state.limits = {
          byLabel: (s.export && s.export.formatLimits) || {},
          def: s.export && s.export.maxFileSizeKb != null ? s.export.maxFileSizeKb : 200,
        };
        // A fresh document starts with the first game the settings list.
        if (!restored) {
          var first = state.presets[0];
          state.doc = Object.assign({}, state.doc, {
            stories: state.doc.stories.map(function (st) {
              return st.headline || st.kind !== "empty" ? st : Object.assign({}, st, { game: first.id, vinnersjanse: first.vinnersjanse });
            }),
          });
        }
        render();
      })
      .catch(function () {
        /* the fallback presets and the default 18+ text stay */
      });
  }

  // ---- rendering -----------------------------------------------------------------
  function render() {
    if (!built) return;
    var label = Ad.LAYOUTS[state.doc.layout].label;
    state.limitKb = Object.prototype.hasOwnProperty.call(state.limits.byLabel, label) ? state.limits.byLabel[label] : state.limits.def;
    spec.refresh(state.doc);
    stage.update(state.doc, { ageText: state.ageText, ageIcon: state.ageIcon });
    panel.refresh(state, fit);
  }

  function commit() {
    save();
    render();
  }

  // ---- document edits -------------------------------------------------------------
  function setStory(i, patch) {
    var stories = state.doc.stories.slice();
    stories[i] = Object.assign({}, stories[i], patch);
    state.doc = Ad.normalizeDoc(Object.assign({}, state.doc, { stories: stories }));
    commit();
  }

  function setCrop(i, patch) {
    setStory(i, { crop: Ad.normalizeCrop(Object.assign({}, state.doc.stories[i].crop, patch)) });
  }

  function setDoc(patch) {
    state.doc = Ad.normalizeDoc(Object.assign({}, state.doc, patch));
    if (patch.layout) fit = null;
    commit();
  }

  function setGame(i, id) {
    if (id === CUSTOM) return setStory(i, { game: CUSTOM });
    var preset = state.presets.filter(function (g) { return g.id === id; })[0];
    if (preset) setStory(i, { game: preset.id, vinnersjanse: preset.vinnersjanse });
  }

  /** The two stories change places as a whole: media, crop, game, text and link. */
  function swapStories() {
    if (state.busyStories.some(function (b) { return b != null; })) return;
    state.doc = Object.assign({}, state.doc, { stories: [state.doc.stories[1], state.doc.stories[0]] });
    commit();
  }

  /** Removes the media only; game, text and link stay for the next file. */
  function clearMedia(i) {
    var keep = state.doc.stories[i];
    uploadSeq[i]++;
    state.busyStories[i] = null;
    stage.setBusy(i, null);
    setStory(i, Object.assign(Ad.emptyStory(), {
      game: keep.game,
      vinnersjanse: keep.vinnersjanse,
      headline: keep.headline,
      ingress: keep.ingress,
      link: keep.link,
    }));
  }

  function toggleTag(id, answer) {
    var tags = Object.assign({}, state.doc.tags);
    // A second click on the chosen answer takes it back — a mis-tap should not
    // leave a wrong code in the report.
    if (tags[id] === answer) delete tags[id];
    else tags[id] = answer;
    setDoc({ tags: tags });
  }

  function set(key, value) {
    state[key] = value;
    commit();
  }

  // ---- uploads ----------------------------------------------------------------------
  function busy(i, progress) {
    state.busyStories[i] = progress;
    stage.setBusy(i, progress);
    panel.refresh(state, fit);
  }

  function uploadPoster(src, time) {
    return M.captureFrame(src, time).then(function (blob) {
      return M.upload(blob, { name: "stillbilde.jpg" });
    });
  }

  function uploadInto(i, file) {
    var token = ++uploadSeq[i];
    var stale = function () {
      return token !== uploadSeq[i];
    };
    busy(i, 0);
    return M.upload(file, {
      onProgress: function (p) {
        if (!stale()) busy(i, p * 0.9);
      },
    })
      .then(function (up) {
        if (stale()) return;
        var base = { name: file.name, bytes: up.bytes, crop: Object.assign({}, Ad.DEFAULT_CROP) };
        if (up.kind === "image") {
          return setStory(i, Object.assign(base, { kind: "image", src: up.url, poster: "", w: up.w, h: up.h, duration: 0, posterTime: 0 }));
        }
        return M.probeVideo(up.url).then(function (info) {
          var time = M.defaultPosterTime(info.duration);
          return uploadPoster(up.url, time).then(function (poster) {
            if (stale()) return;
            setStory(i, Object.assign(base, { kind: "video", src: up.url, poster: poster.url, w: info.w, h: info.h, duration: info.duration, posterTime: time }));
          });
        });
      })
      .catch(function (err) {
        if (!stale()) util.toast((state.doc.layout === "duo" ? Ad.STORY_NAMES[i] + ": " : "") + err.message, "err");
      })
      .then(function () {
        // A newer upload or a "Fjern" owns the story's busy state now.
        if (!stale()) busy(i, null);
      });
  }

  /**
   * Files from a drop or a file picker. `target` is the story they were
   * dropped on, or null for "fill the stories": empty ones first, in order.
   */
  function addFiles(fileList, target) {
    var count = Ad.LAYOUTS[state.doc.layout].stories;
    var usable = [];
    Array.prototype.slice.call(fileList || []).forEach(function (file) {
      var c = M.classify(file);
      if (c.error) util.toast(c.error, "err");
      else usable.push(file);
    });
    if (!usable.length) return;
    var targets = [];
    if (target != null) {
      targets.push(target);
      for (var j = 1; j < count && targets.length < usable.length; j++) targets.push((target + j) % count);
    } else {
      var filled = [];
      for (var k = 0; k < count; k++) filled.push(state.doc.stories[k].kind !== "empty" || state.busyStories[k] != null);
      for (var a = 0; a < count; a++) if (!filled[a]) targets.push(a);
      for (var b = 0; b < count; b++) if (filled[b]) targets.push(b);
      // Two or more files on the 980×600 fill both stories in order.
      if (usable.length >= count) targets = count === 2 ? [0, 1] : [0];
      targets = targets.slice(0, usable.length);
    }
    if (usable.length > targets.length) {
      util.toast(
        (count === 1 ? "980×400 har én sak" : "980×600 har to saker") + " – " + (usable.length - targets.length) + " fil(er) ble ikke brukt.",
        "err"
      );
    }
    targets.forEach(function (story, n) {
      uploadInto(story, usable[n]);
    });
  }

  var posterTimers = [0, 0];
  function setPosterTime(i, time) {
    var story = state.doc.stories[i];
    if (story.kind !== "video") return;
    setStory(i, { posterTime: time });
    clearTimeout(posterTimers[i]);
    posterTimers[i] = setTimeout(function () {
      var src = state.doc.stories[i].src;
      uploadPoster(src, time)
        .then(function (poster) {
          if (state.doc.stories[i].src === src) setStory(i, { poster: poster.url });
        })
        .catch(function (err) {
          util.toast("Stillbilde: " + err.message, "err");
        });
    }, POSTER_DELAY_MS);
  }

  // ---- export -------------------------------------------------------------------------
  function fileBase() {
    var names = window.BULK_NAMES;
    var raw = state.filename || (state.doc.stories[0].headline || "").split("\n")[0];
    return names ? names.sanitizeFilename(raw) : raw;
  }

  // The server's rule (normalizeClickUrl): a whole http(s) address.
  var LINK_RE = /^https?:\/\/[^\s/]+\.[^\s/]+/;

  /** What is wrong with story i's link, or "" (blank is fine for Sak 2). */
  function linkError(i) {
    var link = state.doc.stories[i].link;
    if (!link || LINK_RE.test(link)) return "";
    return "Ikke en gyldig lenke. Lim inn hele adressen med https:// foran, f.eks. https://www.norsk-tipping.no/…";
  }

  /** What still stands between the form and an export, or "". */
  function missing() {
    var stories = Ad.activeStories(state.doc);
    var multi = stories.length > 1;
    if (state.busyStories.slice(0, stories.length).some(function (b) { return b != null; })) return "Venter på opplasting …";
    for (var i = 0; i < stories.length; i++) {
      var name = multi ? Ad.STORY_NAMES[i] : "Saken";
      if (stories[i].kind === "empty") return name + " mangler bilde eller video.";
      if (!stories[i].headline) return name + " mangler overskrift.";
    }
    if (!stories[0].link) return (multi ? "Sak 1" : "Saken") + " mangler lenke.";
    for (var j = 0; j < stories.length; j++) {
      if (linkError(j)) return (multi ? Ad.STORY_NAMES[j] : "Saken") + ": lenken er ikke gyldig.";
    }
    return "";
  }

  function downloadUrl(id, type) {
    return "/api/history/" + encodeURIComponent(id) + "/download" + (type === "html" ? "?type=html" : "");
  }

  function showResult(res) {
    var box = panel.result;
    util.clear(box);
    var r = res.report || {};
    var isHtml = res.outputType === "html";
    var primary = h("a.btn-download", { href: downloadUrl(res.id, isHtml ? "html" : ""), download: "" }, isHtml ? "Last ned HTML5" : "Last ned bilde");
    var files = h("ul.result__files");
    var row = function (name, bytes, note, over) {
      files.appendChild(
        h(
          "li.result__file",
          null,
          h("span.result__file-name", null, name),
          h("span.result__file-size" + (over ? ".is-over" : ""), null, util.formatKb(bytes || 0)),
          note ? h("span.result__file-note", null, note) : null
        )
      );
    };
    if (isHtml) row(r.htmlFile, r.htmlBytes, r.htmlNote, !!(r.htmlLimitBytes && r.htmlBytes > r.htmlLimitBytes));
    row(r.file, r.bytes, r.note, r.limitBytes && r.bytes > r.limitBytes);
    box.appendChild(h("div.result__top", null, h("span.result__text", null, "Ferdig!"), primary));
    box.appendChild(files);
    if (isHtml) {
      box.appendChild(
        h("div.result__alt", null, h("span.result__alt-label", null, "reservebilde:"), h("a.result__alt-link", { href: downloadUrl(res.id, ""), download: "" }, "Last ned bilde"))
      );
    }
    (res.warnings || []).forEach(function (w) {
      box.appendChild(h("p.notice.notice--warning.pu-result__warn", null, w));
    });
    box.hidden = false;
    try {
      primary.click();
    } catch (e) {
      /* the visible link is the fallback */
    }
  }

  function generate() {
    if (state.busy || missing()) return;
    state.busy = true;
    panel.result.hidden = true;
    panel.refresh(state, fit);
    fetch("/api/ntstor/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc: state.doc, filename: fileBase(), outputType: state.outputType, format: state.format }),
    })
      .then(function (res) {
        return res.json().then(function (body) {
          if (!res.ok) throw new Error(body.error || "Eksporten feilet");
          return body;
        });
      })
      .then(function (body) {
        showResult(body);
        window.dispatchEvent(new CustomEvent("ntstor:exported", { detail: body }));
      })
      .catch(function (err) {
        util.toast(err.message, "err");
      })
      .then(function () {
        state.busy = false;
        panel.refresh(state, fit);
      });
  }

  function openProject(url) {
    activate();
    fetch(url)
      .then(function (res) {
        if (!res.ok) throw new Error("Fant ikke prosjektet");
        return res.json();
      })
      .then(function (p) {
        state.doc = Ad.normalizeDoc(p.doc);
        state.filename = p.filename || "";
        state.outputType = p.outputType === "image" ? "image" : "html";
        state.format = ["png", "jpeg", "auto"].indexOf(p.format) !== -1 ? p.format : "png";
        restored = true;
        fit = null;
        panel.result.hidden = true;
        commit();
        util.toast("Storformat-annonsen er åpnet – endre og lag den på nytt.");
      })
      .catch(function (err) {
        util.toast(err.message, "err");
      });
  }

  // ---- build ----------------------------------------------------------------------------
  var app = {
    setStory: setStory,
    setCrop: setCrop,
    setDoc: setDoc,
    setGame: setGame,
    swapStories: swapStories,
    clearMedia: clearMedia,
    toggleTag: toggleTag,
    addFiles: addFiles,
    setPosterTime: setPosterTime,
    set: set,
    fileBase: fileBase,
    missing: missing,
    linkError: linkError,
    generate: generate,
  };

  function specList() {
    var dl = h("dl.pu-spec.ns-spec");
    return {
      node: dl,
      refresh: function (doc) {
        util.clear(dl);
        var g = Ad.geometry(doc);
        var L = g.layout;
        var rows = [
          ["Format", L.name],
          [g.stories.length > 1 ? "Bilder" : "Bilde", Math.round(g.stories[0].media.w) + "×" + Math.round(g.stories[0].media.h)],
          ["Tekstfelt", Math.round(g.stories[0].text.w) + "×" + Math.round(g.stories[0].text.h)],
          ["Overskrift", "Arimo Bold " + Math.round(L.head.size * doc.textScale) + " px"],
          ["Ingress", "Arimo " + L.ingress.size + " px"],
          ["Bakgrunn", doc.bg.toUpperCase()],
        ];
        rows.forEach(function (r) {
          dl.appendChild(h("div", null, h("dt", null, r[0]), h("dd", null, r[1])));
        });
      },
    };
  }

  function build() {
    var view = document.getElementById("view-ntstor");
    var form = h("form.panel.form.pu-form.ns-form", { novalidate: true, autocomplete: "off" });
    var stageHost = h("div.pu-stage.ns-stage");
    spec = specList();
    var preview = h(
      "div.panel.previews.pu-preview",
      null,
      h("div.previews__head", null, h("h2", null, "Forhåndsvisning"), h("span.previews__note", null, "Dra i et bilde for å flytte utsnittet – slipp filer rett på bildet")),
      h("div.previews__body.pu-preview__body", null, stageHost, spec.node)
    );
    view.appendChild(h("div.workspace.pu", null, form, preview));
    panel = NTSTOR.panel.create(form, app);
    stage = NTSTOR.stage.create(stageHost, {
      onPan: function (i, crop) {
        setStory(i, { crop: crop });
      },
      onReset: function (i) {
        setCrop(i, Ad.DEFAULT_CROP);
      },
      onZoom: function (i, zoom) {
        setCrop(i, { zoom: Math.round(zoom) });
      },
      onFiles: addFiles,
      onPick: function (i) {
        var chooser = document.querySelector('.ns-story[data-story="' + i + '"] input[type="file"]');
        if (chooser) chooser.click();
      },
      onFit: function (result) {
        fit = result;
        panel.refresh(state, fit);
      },
    });
    built = true;
  }

  function activate() {
    if (!built) {
      restore();
      build();
      loadSettings();
    }
    render();
    stage.resize();
  }

  NTSTOR.main = { activate: activate, openProject: openProject, state: state };
})();
