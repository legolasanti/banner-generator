/* =========================================================================
   ntstor/panel.js — the Storformat form on the left, in the same four steps
   as the banner builder: 1 Format, 2 Saker (photo/video, game, text, link per
   story), 3 Utseende, 4 Nedlasting, with the generate button in the footer.

   Built once; refresh() only updates what changed, so a slider or a text
   field being used is never rebuilt under the pointer. Every change goes to
   main.js through `app`. The story cards reuse the Artikkelpuff's classes
   (puff-ui.css) so the two workspaces look and behave alike.
   ========================================================================= */
(function () {
  "use strict";

  var NTSTOR = (window.NTSTOR = window.NTSTOR || {});
  var Ad = window.NtStor;
  var M = window.PUFF.media;
  var TAGS = window.BannerFileTags;
  var h = window.WPE.util.h;

  var CUSTOM = "custom";
  var ICON_UPLOAD =
    '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
  var ICON_LINK =
    '<svg class="inputicon__icon" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';

  function svg(markup) {
    var t = document.createElement("template");
    t.innerHTML = markup; // constant markup above, never user input
    return t.content.firstChild;
  }

  function setValue(input, value) {
    if (document.activeElement !== input && input.value !== String(value)) input.value = value;
  }

  function fileChooser(accept, multiple, onFiles) {
    var input = h("input", { type: "file", accept: accept, hidden: true, multiple: !!multiple });
    input.addEventListener("change", function () {
      if (input.files && input.files.length) onFiles(input.files);
      input.value = "";
    });
    return input;
  }

  function step(n, title) {
    return h("h3.fgroup__title", null, h("span.fgroup__step", null, String(n)), title);
  }

  function slider(label, attrs, onInput) {
    var input = h("input", Object.assign({ type: "range", "aria-label": label }, attrs));
    var out = h("output.pu-slider__out");
    input.addEventListener("input", function () {
      onInput(Number(input.value));
    });
    return { node: h("label.pu-slider", null, h("span.pu-slider__name", null, label), input, out), input: input, out: out };
  }

  /** A segmented control whose buttons carry data-val; onPick(value). */
  function segmented(label, options, onPick) {
    var node = h(
      "div.segmented",
      { role: "group", "aria-label": label },
      options.map(function (o) {
        return h("button.seg", { type: "button", dataset: { val: o[0] }, title: o[2] || "" }, o[1]);
      })
    );
    node.addEventListener("click", function (e) {
      var b = e.target.closest(".seg");
      if (b) onPick(b.dataset.val);
    });
    return {
      node: node,
      set: function (value) {
        Array.prototype.forEach.call(node.children, function (b) {
          var on = b.dataset.val === String(value);
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-pressed", on ? "true" : "false");
        });
      },
    };
  }

  function dropTarget(node, onFiles) {
    ["dragenter", "dragover"].forEach(function (type) {
      node.addEventListener(type, function (e) {
        e.preventDefault();
        e.stopPropagation();
        node.classList.add("is-drop");
      });
    });
    node.addEventListener("dragleave", function (e) {
      if (!node.contains(e.relatedTarget)) node.classList.remove("is-drop");
    });
    node.addEventListener("drop", function (e) {
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove("is-drop");
      if (e.dataTransfer.files && e.dataTransfer.files.length) onFiles(e.dataTransfer.files);
    });
  }

  // ---- 1 · format ---------------------------------------------------------------
  function formatSection(app, refs) {
    var choice = h(
      "div.choice.ns-layouts",
      { role: "group", "aria-label": "Format" },
      Ad.LAYOUT_ORDER.map(function (key) {
        var L = Ad.LAYOUTS[key];
        return h(
          "button.seg.choice__opt",
          { type: "button", dataset: { val: key } },
          h("span.ns-layout__shape.ns-layout__shape--" + key, { "aria-hidden": "true" }, h("i"), h("i"), key === "duo" ? h("i") : null, key === "duo" ? h("i") : null),
          h("span.choice__title", null, L.name),
          h("span.choice__desc", null, L.title)
        );
      })
    );
    choice.addEventListener("click", function (e) {
      var b = e.target.closest(".choice__opt");
      if (b) app.setDoc({ layout: b.dataset.val });
    });

    // 980×400: which side the photo is on, where the text sits, photo width.
    var side = segmented("Bildets plassering", [["left", "Bilde til venstre"], ["right", "Bilde til høyre"]], function (v) {
      app.setDoc({ flip: v === "right" });
    });
    var valign = segmented("Tekstens plassering", [["top", "Topp"], ["center", "Midt"], ["bottom", "Bunn"]], function (v) {
      app.setDoc({ valign: v });
    });
    var mediaW = slider("Bildebredde", { min: Ad.LAYOUTS.wide.media.minW, max: Ad.LAYOUTS.wide.media.maxW, step: 2 }, function (v) {
      app.setDoc({ mediaW: v });
    });
    var wideH = slider("Bildehøyde", { min: Ad.LAYOUTS.wide.media.minH, max: Ad.LAYOUTS.wide.media.maxH, step: 2 }, function (v) {
      app.setDoc({ wideH: v });
    });
    var wideOpts = h(
      "div.ns-opts",
      null,
      h("div.field", null, h("span.field__label", null, "Bildet"), side.node),
      h("div.field", null, h("span.field__label", null, "Teksten", h("span.field__hint", null, "loddrett ved siden av bildet")), valign.node),
      h(
        "div.field",
        null,
        mediaW.node,
        wideH.node,
        h("p.field__help", null, "Bredere bilde gir smalere tekstspalte. På 400 px høyde går bildet fra kant til kant, og ANNONSE og 18+ flytter over teksten. Canva-originalen er 528×332.")
      )
    );

    // 980×600: swap the two stories, photo height.
    var swap = h("button.btn-ghost.btn-sm", { type: "button" }, "⇄ Bytt plass på sakene");
    swap.addEventListener("click", function () {
      app.swapStories();
    });
    var mediaH = slider("Bildehøyde", { min: Ad.LAYOUTS.duo.media.minH, max: Ad.LAYOUTS.duo.media.maxH, step: 2 }, function (v) {
      app.setDoc({ mediaH: v });
    });
    var duoW = slider("Bildebredde", { min: Ad.LAYOUTS.duo.media.minW, max: Ad.LAYOUTS.duo.media.maxW, step: 2 }, function (v) {
      app.setDoc({ duoW: v });
    });
    var duoOpts = h(
      "div.ns-opts",
      null,
      h("div.field", null, h("span.field__label", null, "Rekkefølge"), h("div.row", null, swap)),
      h(
        "div.field",
        null,
        duoW.node,
        mediaH.node,
        h("p.field__help", null, "Bredere bilder gir smalere marger på sidene; høyere bilder gir mindre plass til teksten under. Canva-originalen er 400×306.")
      )
    );

    refs.format = function (doc, busy) {
      Array.prototype.forEach.call(choice.children, function (b) {
        var on = b.dataset.val === doc.layout;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      wideOpts.hidden = doc.layout !== "wide";
      duoOpts.hidden = doc.layout !== "duo";
      side.set(doc.flip ? "right" : "left");
      valign.set(doc.valign);
      setValue(mediaW.input, doc.mediaW);
      mediaW.out.textContent = doc.mediaW + " px";
      setValue(wideH.input, doc.wideH);
      wideH.out.textContent = doc.wideH + " px";
      setValue(mediaH.input, doc.mediaH);
      mediaH.out.textContent = doc.mediaH + " px";
      setValue(duoW.input, doc.duoW);
      duoW.out.textContent = doc.duoW + " px";
      swap.disabled = busy.some(function (b) { return b != null; });
    };
    return h(
      "section.fgroup",
      null,
      step(1, "Format"),
      h("div.field", null, choice, h("p.field__help", null, "Bytter du format, beholdes Sak 1 – og Sak 2 ligger klar til 980×600.")),
      wideOpts,
      duoOpts
    );
  }

  // ---- 2 · stories ---------------------------------------------------------------
  function storyCard(app, i) {
    var chooser = fileChooser(M.ACCEPT, false, function (files) {
      app.addFiles(files, i);
    });
    var title = h("span.ns-story__name");
    var size = h("span.pu-slot__size");
    var thumbImg = h("img.pu-slot__img", { alt: "" });
    var kind = h("span.pu-slot__kind");
    var thumb = h("div.pu-slot__thumb", { title: "Bytt fil" }, thumbImg, kind);
    thumb.addEventListener("click", function () {
      chooser.click();
    });
    var file = h("span.pu-slot__file");
    var warn = h("p.pu-slot__warn");
    var btnSwap = h("button.btn-ghost.btn-sm", { type: "button" }, "Bytt fil");
    btnSwap.addEventListener("click", function () {
      chooser.click();
    });
    var btnRemove = h("button.btn-ghost.btn-sm.is-danger", { type: "button" }, "Fjern");
    btnRemove.addEventListener("click", function () {
      app.clearMedia(i);
    });

    var zoom = slider("Zoom", { min: 0, max: Ad.MAX_ZOOM, step: 1, value: 0 }, function (v) {
      app.setCrop(i, { zoom: v });
    });
    var posX = slider("Vannrett", { min: 0, max: 100, step: 1, value: 50 }, function (v) {
      app.setCrop(i, { x: v });
    });
    var posY = slider("Loddrett", { min: 0, max: 100, step: 1, value: 50 }, function (v) {
      app.setCrop(i, { y: v });
    });
    var poster = slider("Stillbilde", { min: 0, max: 10, step: 0.1, value: 0 }, function (v) {
      poster.out.textContent = M.formatSeconds(v);
      app.setPosterTime(i, v);
    });
    var reset = h("button.btn-ghost.btn-sm", { type: "button" }, "Nullstill utsnitt");
    reset.addEventListener("click", function () {
      app.setCrop(i, Ad.DEFAULT_CROP);
    });
    var controls = h(
      "div.pu-slot__controls",
      null,
      zoom.node,
      posX.node,
      posY.node,
      poster.node,
      h("div.pu-slot__row", null, h("span.field__help", null, "Dra i forhåndsvisningen, bruk piltastene eller knip for å zoome."), reset)
    );

    // Game → Vinnersjanse, exactly as in the banner builder.
    var gameId = "ns-game-" + i;
    var game = h("select.select", { id: gameId });
    game.addEventListener("change", function () {
      app.setGame(i, game.value);
    });
    var vinId = "ns-vin-" + i;
    var vinner = h("input.input", { type: "text", id: vinId, maxlength: 120, placeholder: "Tom = ingen vinnersjanse på bildet" });
    vinner.addEventListener("input", function () {
      app.setStory(i, { vinnersjanse: vinner.value, game: CUSTOM });
    });

    var headId = "ns-head-" + i;
    var headCount = h("span.counter");
    var headline = h("textarea.textarea.ns-textarea--head", { id: headId, rows: 3, maxlength: Ad.MAX_HEADLINE, placeholder: i === 0 ? "F.eks. Norsk kvinne vant 405 millioner – her bor hun" : "F.eks. Glimt har aldri vært større favoritter" });
    headline.addEventListener("input", function () {
      app.setStory(i, { headline: headline.value });
    });
    var ingId = "ns-ing-" + i;
    var ingCount = h("span.counter");
    var ingress = h("textarea.textarea", { id: ingId, rows: 2, maxlength: Ad.MAX_INGRESS, placeholder: "Valgfritt – tom gir overskriften hele plassen" });
    ingress.addEventListener("input", function () {
      app.setStory(i, { ingress: ingress.value });
    });
    var fit = h("span.pu-fit");

    var linkErr = h("p.field__error", { id: "ns-link-err-" + i, hidden: true });
    var link = h("input.input", { type: "url", spellcheck: "false", inputmode: "url", "aria-describedby": linkErr.id });
    var showLinkError = function (force) {
      var err = app.linkError(i);
      if (err && !force && linkErr.hidden) err = "";
      linkErr.textContent = err;
      linkErr.hidden = !err;
      link.setAttribute("aria-invalid", err ? "true" : "false");
    };
    link.addEventListener("input", function () {
      app.setStory(i, { link: link.value.trim() });
    });
    link.addEventListener("blur", function () {
      showLinkError(true);
    });

    var node = h(
      "article.pu-slot.ns-story",
      { dataset: { story: String(i) } },
      chooser,
      h("div.pu-slot__title.ns-story__title", null, h("span.pu-slot__num", null, String(i + 1)), title, size),
      h(
        "div.pu-slot__top",
        null,
        thumb,
        h("div.pu-slot__body", null, file, h("div.pu-slot__actions", null, btnSwap, btnRemove))
      ),
      // Or a photo from a link, straight into this story.
      M.linkRow(function (f) {
        app.addFiles([f], i);
      }, (i === 0 ? "Sak 1" : "Sak 2") + " – bildelenke"),
      controls,
      warn,
      h(
        "div.ns-story__fields",
        null,
        h("div.ns-row2", null,
          h("div.field", null, h("label.field__label", { for: gameId }, "Spilltype"), h("div.select-wrap", null, game)),
          h("div.field", null, h("label.field__label", { for: vinId }, "Vinnersjanse", h("span.field__hint", null, "på bildet")), vinner)
        ),
        h("div.field", null, h("label.field__label", { for: headId }, "Overskrift", h("span.field__hint", null, "påkrevd · Enter = linjeskift"), headCount), headline),
        h("div.field", null, h("label.field__label", { for: ingId }, "Ingress", h("span.field__hint", null, "valgfri"), ingCount), ingress, fit),
        h("div.field", null, h("span.field__label", null, "Lenke"), h("div.inputicon", null, svg(ICON_LINK), link), linkErr)
      )
    );
    dropTarget(node, function (files) {
      app.addFiles(files, i);
    });

    function refresh(story, busy, box, fitInfo, ctx) {
      var empty = story.kind === "empty";
      title.textContent = ctx.multi ? Ad.STORY_NAMES[i] : "Saken";
      size.textContent = "bilde " + Math.round(box.w) + "×" + Math.round(box.h);
      node.classList.toggle("is-empty", empty);
      node.classList.toggle("is-busy", busy != null);
      var src = story.kind === "video" ? story.poster : story.src;
      if (src) {
        if (thumbImg.getAttribute("src") !== src) thumbImg.setAttribute("src", src);
      } else thumbImg.removeAttribute("src");
      thumbImg.hidden = !src;
      kind.textContent = empty ? "" : story.kind === "video" ? "Video" + (story.duration ? " · " + M.formatSeconds(story.duration) : "") : "Bilde";
      kind.hidden = empty;
      file.textContent =
        busy != null
          ? "Laster opp … " + Math.round(busy * 100) + " %"
          : empty
          ? "Tom – slipp et bilde eller en video her"
          : [story.name || (story.kind === "video" ? "video" : "bilde"), story.w && story.h ? story.w + "×" + story.h : "", M.formatBytes(story.bytes)].filter(Boolean).join(" · ");
      btnRemove.disabled = empty;
      btnSwap.textContent = empty ? "Velg fil" : "Bytt fil";
      thumb.title = btnSwap.textContent;
      controls.hidden = empty;
      setValue(zoom.input, story.crop.zoom);
      zoom.out.textContent = Math.round(story.crop.zoom) + " %";
      var room = Ad.spare(story.w, story.h, box.w, box.h, story.crop);
      [[posX, story.crop.x, room.x], [posY, story.crop.y, room.y]].forEach(function (row) {
        setValue(row[0].input, row[1]);
        row[0].out.textContent = Math.round(row[1]) + " %";
        row[0].input.disabled = empty || row[2] < 0.5;
        row[0].node.classList.toggle("is-disabled", row[0].input.disabled);
        row[0].node.title = row[0].input.disabled ? "Zoom inn litt for å kunne flytte bildet denne veien" : "";
      });
      poster.node.hidden = story.kind !== "video";
      if (story.kind === "video") {
        poster.input.max = String(Math.max(0.1, Math.floor((story.duration || 0.1) * 10) / 10));
        setValue(poster.input, story.posterTime || 0);
        poster.out.textContent = M.formatSeconds(story.posterTime || 0);
      }
      // A source smaller than the box gets enlarged, and an enlarged photo is
      // soft — say so while it can still be swapped.
      var place = Ad.placement(story.w, story.h, box.w, box.h, story.crop);
      var k = story.w ? place.width / story.w : 0;
      warn.textContent = !empty && k > 1.05 ? "Lav oppløsning: forstørres " + Math.round(k * 100) + " % i annonsen og kan bli uskarp." : "";
      warn.hidden = !warn.textContent;

      // Game list from Innstillinger, plus «Egendefinert».
      var presets = ctx.presets;
      var sig = presets.map(function (g) { return g.id + ":" + g.label; }).join("|");
      if (game._sig !== sig) {
        while (game.firstChild) game.removeChild(game.firstChild);
        presets.forEach(function (g) {
          game.appendChild(h("option", { value: g.id }, g.label));
        });
        game.appendChild(h("option", { value: CUSTOM }, "Egendefinert"));
        game._sig = sig;
      }
      var known = presets.some(function (g) { return g.id === story.game; });
      game.value = known ? story.game : CUSTOM;
      setValue(vinner, story.vinnersjanse);

      setValue(headline, story.headline);
      setValue(ingress, story.ingress);
      headCount.textContent = story.headline.length + " / " + Ad.MAX_HEADLINE;
      ingCount.textContent = story.ingress.length + " / " + Ad.MAX_INGRESS;
      link.placeholder = i === 0 ? "https://www.norsk-tipping.no/…" : "Tom = samme lenke som Sak 1";
      link.setAttribute("aria-label", (ctx.multi ? Ad.STORY_NAMES[i] : "Saken") + " – lenke");
      setValue(link, story.link);
      showLinkError(document.activeElement !== link);

      var f = fitInfo || null;
      fit.className = "pu-fit";
      if (!story.headline || !f) fit.textContent = "";
      else if (!f.fits) {
        fit.textContent = "For mye tekst – blir kuttet. Kort ned overskriften eller ingressen.";
        fit.classList.add("is-bad");
      } else if (f.scale < 0.995) {
        fit.textContent = "Passer – overskriften er krympet til " + Math.round(f.scale * 100) + " %" + (ctx.multi ? " (lik størrelse i begge sakene)." : ".");
        fit.classList.add("is-warn");
      } else {
        fit.textContent = story.ingress ? "Passer – overskrift og ingress i full størrelse." : "Passer – uten ingress får overskriften hele plassen.";
        fit.classList.add("is-ok");
      }
    }

    return { node: node, refresh: refresh };
  }

  function storiesSection(app, refs) {
    var chooser = fileChooser(M.ACCEPT, true, function (files) {
      app.addFiles(files, null);
    });
    var hint = h("strong");
    var zone = h(
      "div.dropzone.pu-drop",
      { tabindex: "0", role: "button", "aria-label": "Last opp bilder og video" },
      chooser,
      h("div.dropzone__empty", null, svg(ICON_UPLOAD), h("p", null, hint, h("br"), "eller klikk for å velge"), h("span.dropzone__hint", null, "JPG · PNG · WEBP · AVIF · GIF · MP4 · WEBM"))
    );
    zone.addEventListener("click", function (e) {
      if (e.target !== chooser) chooser.click();
    });
    zone.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        chooser.click();
      }
    });
    dropTarget(zone, function (files) {
      app.addFiles(files, null);
    });
    zone.addEventListener("drop", function () {
      zone.classList.remove("is-drag");
    });

    refs.cards = [storyCard(app, 0), storyCard(app, 1)];
    var help = h("p.field__help");
    refs.storyZone = function (multi) {
      hint.textContent = multi ? "Dra inn to bilder eller videoer" : "Dra inn et bilde eller en video";
      chooser.multiple = multi;
      help.textContent = multi
        ? "Første fil blir Sak 1, den andre Sak 2. Du kan også slippe en fil rett på en sak her eller i forhåndsvisningen."
        : "Du kan også slippe filen rett på bildet i forhåndsvisningen.";
    };
    return h("section.fgroup", null, step(2, "Saker"), h("div.field", null, zone, help), h("div.pu-slots", null, refs.cards.map(function (c) { return c.node; })));
  }

  // ---- 3 · appearance -------------------------------------------------------------
  function lookSection(app, refs) {
    var swatches = h(
      "div.ns-swatches",
      { role: "group", "aria-label": "Bakgrunnsfarge" },
      Ad.BACKGROUNDS.map(function (b) {
        return h("button.ns-swatch", { type: "button", dataset: { val: b.id }, title: b.name + " " + b.id.toUpperCase(), "aria-label": b.name }, h("span.ns-swatch__chip", { style: "background:" + b.id }), h("span.ns-swatch__name", null, b.name));
      })
    );
    swatches.addEventListener("click", function (e) {
      var b = e.target.closest(".ns-swatch");
      if (b) app.setDoc({ bg: b.dataset.val });
    });
    var picker = h("input", { type: "color", "aria-label": "Egen bakgrunnsfarge" });
    var hex = h("span.colorpick__hex");
    picker.addEventListener("input", function () {
      app.setDoc({ bg: picker.value });
    });
    var custom = h("label.colorpick", { title: "Egen farge" }, picker, hex);

    var textScale = slider("Tekst", { min: Ad.TEXT_SCALE.min * 100, max: Ad.TEXT_SCALE.max * 100, step: 5 }, function (v) {
      app.setDoc({ textScale: v / 100 });
    });
    var label = h("input.input", { type: "text", id: "ns-label", maxlength: 40, placeholder: Ad.DEFAULT_LABEL });
    label.addEventListener("input", function () {
      app.setDoc({ label: label.value });
    });
    var vinStyle = segmented(
      "Vinnersjanse-stil",
      [["strip", "Stripe", "Hvit tekst på mørk stripe – leselig på alle bilder"], ["dark", "Mørk tekst", "Som Canva-originalen – til lyse bilder"], ["light", "Lys tekst", "Til mørke bilder"]],
      function (v) {
        app.setDoc({ vinnerStyle: v });
      }
    );

    refs.look = function (doc) {
      Array.prototype.forEach.call(swatches.children, function (b) {
        var on = b.dataset.val === doc.bg;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      setValue(picker, doc.bg);
      hex.textContent = doc.bg.toUpperCase();
      custom.classList.toggle("is-active", !Ad.BACKGROUNDS.some(function (b) { return b.id === doc.bg; }));
      setValue(textScale.input, Math.round(doc.textScale * 100));
      textScale.out.textContent = Math.round(doc.textScale * 100) + " %";
      setValue(label, doc.label);
      vinStyle.set(doc.vinnerStyle);
    };
    return h(
      "section.fgroup",
      null,
      step(3, "Utseende"),
      h("div.field", null, h("span.field__label", null, "Bakgrunn"), h("div.ns-bgrow", null, swatches, custom)),
      h("div.field", null, textScale.node, h("p.field__help", null, "Startstørrelsen på teksten. Blir det for trangt, krymper overskriften av seg selv.")),
      h("div.field", null, h("label.field__label", { for: "ns-label" }, "Merking", h("span.field__hint", null, "tom = «ANNONSE»")), label),
      h("div.field", null, h("span.field__label", null, "Vinnersjanse-stil"), vinStyle.node),
      h("p.field__help", null, "18+ | Hjelpelinjen.no og Norsk Tipping-merket står alltid øverst til høyre. Teksten og et eget merke endres under Innstillinger.")
    );
  }

  // ---- 4 · download -----------------------------------------------------------------
  function tagQuestions(app) {
    var list = h("div.tagq__list");
    var rows = TAGS.QUESTIONS.map(function (q) {
      var textId = "ns-tagq-" + q.id;
      var row = h(
        "div.tagq__row",
        { dataset: { q: q.id } },
        h("span.tagq__key", { "aria-hidden": "true" }, q.id),
        h("span.tagq__text", { id: textId }, h("span.tagq__title", null, q.title), h("span.tagq__ask", null, q.question + (q.example ? " F.eks. «" + q.example + "»" : "")))
      );
      if (q.auto) {
        row.appendChild(h("span.tagq__auto", { "aria-labelledby": textId }));
      } else {
        var group = h(
          "div.segmented.tagq__seg",
          { role: "radiogroup", "aria-labelledby": textId },
          [["1", "Ja"], ["0", "Nei"]].map(function (p) {
            var btn = h("button.seg", { type: "button", role: "radio", dataset: { val: p[0] } }, p[1]);
            btn.addEventListener("click", function () {
              app.toggleTag(q.id, p[0] === "1");
            });
            return btn;
          })
        );
        row.appendChild(group);
      }
      list.appendChild(row);
      return row;
    });
    var codeChip = h("span.tagq__code", { "aria-hidden": "true" });
    var note = h("p.tagq__note");
    var node = h(
      "fieldset.field.tagq",
      null,
      h("legend.tagq__head", null, h("span.field__label", null, "Kreativkode", h("span.field__hint", null, "legges til i filnavnet")), codeChip),
      list,
      note
    );
    function refresh(doc) {
      var headline = doc.stories[0].headline;
      var answers = TAGS.resolve(doc.tags, headline);
      rows.forEach(function (row) {
        var v = answers[row.dataset.q];
        row.classList.toggle("is-answered", v !== null);
        Array.prototype.forEach.call(row.querySelectorAll(".seg"), function (btn) {
          var on = v !== null && (btn.dataset.val === "1") === v;
          btn.classList.toggle("is-active", on);
          btn.setAttribute("aria-checked", on ? "true" : "false");
        });
        var auto = row.querySelector(".tagq__auto");
        if (auto) {
          var n = TAGS.textLength(headline);
          auto.textContent = n ? (v ? "Ja" : "Nei") + " · " + n + " tegn" : "Skriv overskrift";
          auto.classList.toggle("is-empty", !n);
        }
      });
      var code = TAGS.code(doc.tags, headline);
      codeChip.textContent = code || TAGS.draft(doc.tags, headline);
      codeChip.classList.toggle("is-done", !!code);
      var open = TAGS.QUESTIONS.filter(function (q) { return answers[q.id] === null; });
      var left = open.filter(function (q) { return !q.auto; }).length;
      note.textContent = code
        ? "Koden står i navnet på reservebildet og HTML5-pakken."
        : open.length === 1 && open[0].auto
        ? "Skriv en overskrift i Sak 1, så måles T automatisk."
        : "Svar på " + (left === 1 ? "ett spørsmål til" : left + " spørsmål til") + ", så kommer koden i filnavnet.";
      note.classList.toggle("is-done", !!code);
    }
    return { node: node, refresh: refresh };
  }

  function exportSection(app, refs) {
    var name = h("input.input", { type: "text", id: "ns-filename", maxlength: 60, placeholder: "vikinglotto-vinner-uke48", spellcheck: "false" });
    name.addEventListener("input", function () {
      app.set("filename", name.value);
    });
    var preview = h("span.field__preview.pu-filename");
    var tags = tagQuestions(app);
    var choice = h(
      "div.choice",
      { role: "group", "aria-label": "Nedlastingstype" },
      h("button.seg.choice__opt", { type: "button", dataset: { val: "image" } }, h("span.choice__title", null, "Bilde"), h("span.choice__desc", null, "PNG/JPEG – video vises som stillbilde")),
      h("button.seg.choice__opt", { type: "button", dataset: { val: "html" } }, h("span.choice__title", null, "HTML5"), h("span.choice__desc", null, "ZIP til Google Ad Manager – med video og lenker"))
    );
    choice.addEventListener("click", function (e) {
      var b = e.target.closest(".choice__opt");
      if (b) app.set("outputType", b.dataset.val);
    });
    var fmt = segmented("Filformat", [["png", "PNG"], ["jpeg", "JPEG"], ["auto", "Auto"]], function (v) {
      app.set("format", v);
    });
    var note = h("span.field__preview");

    refs.exportFields = function (state) {
      var L = Ad.LAYOUTS[state.doc.layout];
      setValue(name, state.filename);
      var code = TAGS.code(state.doc.tags, state.doc.stories[0].headline);
      preview.textContent = (app.fileBase() || "storformat") + "-" + TAGS.withCode(L.fileStem, code) + (state.outputType === "html" ? ".zip" : "." + (state.format === "jpeg" ? "jpg" : "png"));
      Array.prototype.forEach.call(choice.children, function (b) {
        var on = b.dataset.val === state.outputType;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      fmt.set(state.format);
      tags.refresh(state.doc);
      var hasVideo = Ad.activeStories(state.doc).some(function (s) { return s.kind === "video"; });
      note.textContent =
        state.outputType === "html"
          ? "Reservebildet (" + L.name + ") lages samtidig og lastes ned fra Historikk." +
            (hasVideo
              ? " Med video holdes pakken under 1 MB, grensen i Google Ad Manager – kortere video gir skarpere bilde."
              : state.limitKb > 0
              ? " Pakken holdes under " + state.limitKb + " KB."
              : "")
          : hasVideo
          ? "Bildeversjonen viser stillbildet du valgte fra videoen."
          : "";
    };
    return h(
      "section.fgroup",
      null,
      step(4, "Nedlasting"),
      h("div.field", null, h("label.field__label", { for: "ns-filename" }, "Filnavn", h("span.field__hint", null, "uten filtype")), name, preview),
      tags.node,
      h("div.field", null, h("span.field__label", null, "Nedlastingstype"), choice, note),
      h("div.field", null, h("span.field__label", null, "Filformat", h("span.field__hint", null, "bilde og reservebilde")), fmt.node)
    );
  }

  // ---- footer ------------------------------------------------------------------------
  function footer(app, refs) {
    var btn = h("button.btn-generate", { type: "submit" }, h("span.btn-generate__spinner", { "aria-hidden": "true" }), h("span.btn-generate__label", null, "Lag Storformat"));
    var hint = h("p.form__hint");
    var result = h("div.result", { hidden: true });
    refs.footer = function (state, missing) {
      var L = Ad.LAYOUTS[state.doc.layout];
      btn.disabled = !!missing || state.busy;
      btn.classList.toggle("is-loading", !!state.busy);
      btn.lastChild.textContent = state.busy ? "Lager …" : "Lag " + L.name + " · " + (state.outputType === "html" ? "HTML5" : "bilde");
      hint.textContent = missing || "";
      hint.hidden = !missing;
    };
    refs.result = result;
    return h("div.form__footer", null, btn, hint, result);
  }

  /**
   * @param {HTMLElement} host  the form element
   * @param {Object} app        main.js callbacks
   */
  function create(host, app) {
    var refs = {};
    var scroll = h(
      "div.form__scroll",
      null,
      h(
        "header.form__intro",
        null,
        h("h1.form__title", null, "Norsk Tipping"),
        h("p.form__desc", null, "Storformat: 980×400 med én sak, eller 980×600 med to. ANNONSE, 18+ | Hjelpelinjen.no og vinnersjansen kommer på av seg selv."),
        h(
          "div.segmented.segmented--block.house-mode",
          { role: "group", "aria-label": "Norsk Tipping-type" },
          h("button.seg", { type: "button", dataset: { ntMode: "bannere" }, "aria-pressed": "false" }, "Bannere · 3 formater"),
          h("button.seg.is-active", { type: "button", dataset: { ntMode: "stor" }, "aria-pressed": "true" }, "Storformat · 2 formater")
        )
      ),
      formatSection(app, refs),
      storiesSection(app, refs),
      lookSection(app, refs),
      exportSection(app, refs)
    );
    host.appendChild(scroll);
    host.appendChild(footer(app, refs));
    host.addEventListener("submit", function (e) {
      e.preventDefault();
      app.generate();
    });

    function refresh(state, fit) {
      var doc = state.doc;
      var g = Ad.geometry(doc);
      var multi = g.stories.length > 1;
      var ctx = { multi: multi, presets: state.presets };
      refs.format(doc, state.busy ? [0] : state.busyStories);
      refs.storyZone(multi);
      refs.cards.forEach(function (card, i) {
        var shown = i < g.stories.length;
        card.node.hidden = !shown;
        if (shown) card.refresh(doc.stories[i], state.busyStories[i], g.stories[i].media, fit && fit[i], ctx);
      });
      refs.look(doc);
      refs.exportFields(state);
      refs.footer(state, app.missing());
    }

    return { refresh: refresh, result: refs.result };
  }

  NTSTOR.panel = { create: create };
})();
