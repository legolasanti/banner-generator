/* =========================================================================
   bulk/source.js — getting the sheet in, and the photos behind it.

   Four ways in, all ending in the same rows (the server reads every one of
   them with lib/bulk/sheet.js, so they cannot disagree):
     • a Google Sheets link       → POST /api/bulk/sheet {url}
     • an .xlsx / .csv / .tsv file → POST /api/bulk/sheet-file
     • cells pasted from Sheets   → POST /api/bulk/sheet {text}
     • the built-in example       → the same template the CSV download holds

   Then every photo is fetched by the server, four at a time, and each row
   shows its own result — one dead link costs one row, not the run.
   ========================================================================= */
(function () {
  "use strict";

  var BULK = (window.BULK = window.BULK || {});
  var store = BULK.store;
  var state = BULK.state;
  var h = window.WPE.util.h;

  var IMAGE_CONCURRENCY = 4;
  // A Google Sheets link, with or without https://; the second form also has
  // the sheet's ID (a published /d/e/… link counts).
  var SHEETS_LINK = /^(?:https?:\/\/)?docs\.google\.com\/spreadsheets\//i;
  var SHEETS_LINK_WITH_ID = /^(?:https?:\/\/)?docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]{20,}/i;
  var imageQueue = [];
  var imageActive = 0;
  // URL → finished image, so reloading the sheet does not fetch again.
  var imageCache = {};

  function toast(message, kind) {
    var host = document.getElementById("toasts");
    if (!host) return;
    var t = h("div", { class: "toast" + (kind ? " toast--" + kind : "") }, h("span.toast__dot"), h("span", null, message));
    host.appendChild(t);
    setTimeout(function () {
      t.classList.add("is-out");
      setTimeout(function () { t.remove(); }, 320);
    }, kind === "err" ? 5200 : 3200);
  }

  function readJson(res) {
    return res
      .json()
      .catch(function () { return {}; })
      .then(function (data) {
        if (!res.ok) throw new Error(data.error || "Noe gikk galt (HTTP " + res.status + ")");
        return data;
      });
  }

  /** Why a pasted link cannot be a Google Sheet, or "" when it can. */
  function sheetLinkProblem(url) {
    if (!url) return "Lim inn lenken til regnearket først.";
    if (!SHEETS_LINK.test(url)) return "Dette er ikke en Google Sheets-lenke – den skal starte med docs.google.com/spreadsheets";
    if (!SHEETS_LINK_WITH_ID.test(url)) return "Lenken mangler regnearkets ID. Kopier hele adressen fra adressefeltet i Google Sheets.";
    return "";
  }

  /** The server's reason in words that say what to do about it. */
  function explainSheetError(message) {
    var m = String(message || "");
    if (/HTTP 404/.test(m)) return "Fant ikke regnearket (HTTP 404). Lenken er feil, eller arket er slettet – kopier lenken på nytt fra adressefeltet i Google Sheets.";
    if (/ikke delt/i.test(m)) return "Regnearket er ikke delt. Åpne det i Google Sheets, velg Del → Alle med lenken (Leser), og hent på nytt.";
    if (/HTTP 40[13]|Fikk ikke tilgang/i.test(m)) return "Fikk ikke åpne regnearket: det er ikke delt, eller lenken peker på et ark som ikke finnes. Velg Del → Alle med lenken (Leser) i Google Sheets, og sjekk at lenken er kopiert helt.";
    return m || "Kunne ikke lese regnearket.";
  }

  // ---- loading the sheet --------------------------------------------------
  function accept(data, source, merge) {
    if (!data.rows || !data.rows.length) {
      var why = (data.warnings && data.warnings[0]) || "Fant ingen rader i arket.";
      throw new Error(why);
    }
    var meta = {
      source: Object.assign({}, data.source || {}, source || {}),
      columns: data.columns,
      warnings: data.warnings,
      guessed: data.guessed,
    };
    var kept = merge ? store.mergeRows(data.rows, meta) : (store.setRows(data.rows, meta), 0);
    state.rows.forEach(queueImage);
    var n = data.rows.length;
    var msg = n + (n === 1 ? " rad lest" : " rader lest") + " fra arket";
    if (kept) msg += " · " + kept + " beholdt det du hadde justert";
    toast(msg, "ok");
  }

  function fromUrl(url, merge) {
    return fetch("/api/bulk/sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: url }),
    })
      .then(readJson)
      .then(function (data) { accept(data, null, merge); });
  }

  function fromText(text) {
    return fetch("/api/bulk/sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text }),
    })
      .then(readJson)
      .then(function (data) { accept(data); });
  }

  function fromFile(file) {
    if (!file) return Promise.resolve();
    if (file.size > 5 * 1024 * 1024) return Promise.reject(new Error("Filen er for stor (maks 5 MB)"));
    var fd = new FormData();
    fd.append("file", file, file.name);
    return fetch("/api/bulk/sheet-file", { method: "POST", body: fd })
      .then(readJson)
      .then(function (data) { accept(data); });
  }

  function fromDemo() {
    return fetch("/api/bulk/template.csv?product=" + encodeURIComponent(state.product))
      .then(function (res) {
        if (!res.ok) throw new Error("Kunne ikke hente eksempelet");
        return res.text();
      })
      .then(function (text) {
        return fetch("/api/bulk/sheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: text }),
        });
      })
      .then(readJson)
      .then(function (data) { accept(data, { kind: "demo" }); });
  }

  /**
   * Re-read the same Google/URL source (after the sheet was edited). Rows
   * that are still the same row keep what was adjusted here (see
   * store.mergeRows).
   */
  function reload() {
    var src = state.source;
    if (!src || !src.url) return Promise.reject(new Error("Denne kilden kan ikke hentes på nytt"));
    store.flushEdits();
    return fromUrl(src.url, true);
  }

  // ---- photos ------------------------------------------------------------
  var LOCAL_FILE = "(lokal fil) ";

  function queueImage(row) {
    if (!row.imageUrl) {
      store.updateRow(row, { image: { status: "missing" } });
      return;
    }
    if (row.image && row.image.status === "ok" && row.image.id) return; // restored session, or kept on reload
    // An uploaded photo has no link to fetch again.
    if (row.imageUrl.indexOf(LOCAL_FILE) === 0) {
      store.updateRow(row, { image: { status: "error", error: "Bildet var en lokal fil og er ikke lenger på serveren – last det opp på nytt i Juster" } });
      return;
    }
    var cached = imageCache[row.imageUrl];
    if (cached) {
      store.updateRow(row, { image: cached });
      return;
    }
    store.updateRow(row, { image: { status: "waiting" } });
    imageQueue.push(row);
    pumpImages();
  }

  function pumpImages() {
    while (imageActive < IMAGE_CONCURRENCY && imageQueue.length) {
      var row = imageQueue.shift();
      if (state.rows.indexOf(row) === -1) continue;
      imageActive++;
      loadImage(row).then(function () {
        imageActive--;
        pumpImages();
      });
    }
  }

  function loadImage(row) {
    var url = row.imageUrl;
    store.updateRow(row, { image: { status: "loading" } });
    return fetch("/api/bulk/image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: url }),
    })
      .then(readJson)
      .then(function (img) {
        var image = Object.assign({ status: "ok" }, img);
        imageCache[url] = image;
        // The URL may have been edited while this was in flight.
        if (row.imageUrl === url) store.updateRow(row, { image: image });
      })
      .catch(function (err) {
        // A dead link is fixed with a new one; say where.
        var message = /HTTP 404/.test(err.message) ? err.message + " – lim inn en ny lenke i Juster" : err.message;
        if (row.imageUrl === url) store.updateRow(row, { image: { status: "error", error: message } });
      });
  }

  /** Replace one row's photo with a local file. */
  function uploadImage(row, file) {
    if (!file) return Promise.resolve();
    if (!/^image\/(jpeg|png|webp|avif|gif)$/.test(file.type)) {
      return Promise.reject(new Error("Kun JPG, PNG, WEBP, AVIF eller GIF"));
    }
    var fd = new FormData();
    fd.append("image", file, file.name);
    store.updateRow(row, { image: { status: "loading" } });
    return fetch("/api/bulk/image-file", { method: "POST", body: fd })
      .then(readJson)
      .then(function (img) {
        store.updateRow(row, { imageUrl: LOCAL_FILE + file.name, image: Object.assign({ status: "ok" }, img), pos: null });
      })
      .catch(function (err) {
        store.updateRow(row, { image: { status: "error", error: err.message } });
        throw err;
      });
  }

  function setImageUrl(row, url) {
    var clean = String(url || "").trim();
    // Not "ok" any more, or queueImage would keep the old photo.
    store.updateRow(row, { imageUrl: clean, pos: null, image: { status: "waiting" } });
    queueImage(row);
  }

  function retryFailed() {
    state.rows.forEach(function (row) {
      if (row.image && row.image.status === "error") refetchImage(row);
    });
  }

  /** Fetch one row's photo from its link again (it may have been fixed). */
  function refetchImage(row) {
    if (!row) return;
    delete imageCache[row.imageUrl];
    store.updateRow(row, { image: { status: "waiting" } });
    queueImage(row);
  }

  /**
   * A restored session's photos may have been cleared from the server since
   * (they are kept for a few weeks unused), and the browser's copy of a
   * preview says nothing about that. Ask once for the whole sheet; a photo
   * that is gone is fetched again from its link. The rest count as used, so
   * the clean-up leaves them alone.
   */
  function checkRestoredImages() {
    var ids = {};
    state.rows.forEach(function (row) {
      if (row.image && row.image.status === "ok" && row.image.id) ids[row.image.id] = true;
    });
    var list = Object.keys(ids);
    if (!list.length) return Promise.resolve(0);
    return fetch("/api/bulk/image-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: list }),
    })
      .then(readJson)
      .then(function (res) {
        var gone = {};
        (res.missing || []).forEach(function (id) { gone[id] = true; });
        var n = 0;
        state.rows.forEach(function (row) {
          if (!row.image || !gone[row.image.id]) return;
          n++;
          Object.keys(imageCache).forEach(function (url) {
            if (imageCache[url].id === row.image.id) delete imageCache[url];
          });
          store.updateRow(row, { image: { status: "waiting" } });
          queueImage(row);
        });
        return n;
      })
      .catch(function () { return 0; /* the run checks again; nothing is lost */ });
  }

  /** A run found a photo gone: mark the row so it is fetched again. */
  function imageGone(row, message) {
    if (!row) return;
    delete imageCache[row.imageUrl];
    store.updateRow(row, { image: { status: "error", error: message || "Bildet er ikke lenger på serveren – hent det på nytt" } });
  }

  function pendingImages() {
    return state.rows.filter(function (r) {
      return r.image && (r.image.status === "waiting" || r.image.status === "loading");
    }).length;
  }

  // ---- the start screen -------------------------------------------------
  // What each column means, by its name in the example sheet; the examples
  // themselves come from that sheet (public/bulk/products.js), so the guide
  // shows the chosen product's real columns.
  var REQUIRED = { Overskrift: true, Bildelenke: true };
  function columnNote(name, productId) {
    var house = productId === "houseads";
    return {
      Overskrift: house
        ? "Teksten i banneret. Størrelsen velges automatisk per format."
        : "Teksten i banneret. Settes ned (til 75 %) i formater der den ellers ikke får plass.",
      Ingress: "Teksten under overskriften i 308×380. Tomt = ingen ingress.",
      Bildelenke: "Direkte lenke til bildet. Google Drive- og Dropbox-delingslenker virker også.",
      Merkevare:
        productId === "norsktipping"
          ? "Etiketten over overskriften. Tomt = NORSK TIPPING, eller det du velger for hele kjøringen."
          : "Annonsørens navn i den grønne etiketten. Tomt = merkevaren du velger for hele kjøringen.",
      Knappetekst: "Tomt = «Les mer her», eller teksten du velger for hele kjøringen. Én linje.",
      Spilltype: "Lotto, Vikinglotto, Eurojackpot, Sport … som i Norsk Tipping-fanen. Gir riktig vinnersjanse. Tomt = spillet for hele kjøringen.",
      Vinnersjanse: "Egen tekst i stedet for spillets. Tomt = spillets vinnersjanse.",
      Filnavn: "Uten filtype. Tomt = lages fra overskriften.",
      Skrift: "Halvfet / Normal. Tomt = valget for hele kjøringen.",
      Fokus: "Hvor bildet skal holdes når det beskjæres (topp · bunn venstre · 30/70). Tomt = automatisk.",
      "Klikk-lenke": "Bare for HTML5. Tomt = standardlenken du setter ved nedlasting.",
    }[name] || "";
  }

  function guideRows(productId) {
    var t = window.BULK_PRODUCTS.get(productId).template;
    return t[0].map(function (name, i) {
      var example = "";
      for (var r = 1; r < t.length && !example; r++) example = t[r][i];
      if (/^https?:\/\//.test(example)) example = name === "Bildelenke" ? "https://…/bilde.jpg" : example.replace(/^(https?:\/\/[^/]+\/).*$/, "$1…");
      return [name, REQUIRED[name] ? "Ja" : "Nei", example || "–", columnNote(name, productId)];
    });
  }

  function guide() {
    var house = state.product === "houseads";
    var limits = store.allSpecs().map(function (spec) {
      var r = spec.autoFit;
      return h("li", null, h("b", null, spec.width + "×" + spec.height), h("span", null, r ? "maks ca. " + r.maxChars + " tegn" : spec.name));
    });
    return h(
      "details.bk-guide",
      null,
      h("summary", null, "Slik må regnearket se ut"),
      h(
        "div.bk-guide__body",
        null,
        h(
          "p",
          null,
          "Første rad er kolonnenavn – rekkefølgen spiller ingen rolle, og andre kolonner (notater, ",
          h("code", null, "=LEN(A2)"),
          ", ",
          h("code", null, "=IMAGE(B2)"),
          ") blir ignorert. Én rad = én banner i alle valgte størrelser."
        ),
        h(
          "table.bk-guide__table",
          null,
          h("thead", null, h("tr", null, h("th", null, "Kolonne"), h("th", null, "Må med"), h("th", null, "Eksempel"), h("th", null, "Merknad"))),
          h(
            "tbody",
            null,
            guideRows(state.product).map(function (g) {
              return h("tr", null, h("td", null, h("b", null, g[0])), h("td", null, g[1]), h("td", null, h("code", null, g[2])), h("td", null, g[3]));
            })
          )
        ),
        h("p.bk-guide__sub", null, house ? "Lengste overskrift som får plass (på 70 %):" : "Formatene:"),
        h("ul.bk-guide__limits", null, limits),
        h(
          "p.bk-guide__note",
          null,
          house
            ? "Kortere tekst blir større (opptil 120 %), lengre blir mindre (ned til 70 %). Reglene kan endres under «Tekststørrelse-regler» når arket er lastet."
            : (state.product === "readpeak" ? "Overskrift, ingress og knappetekst" : "Overskrift og ingress") +
              " måles i hvert format. Tekst som blir kuttet eller deler et ord, merkes Feil før noe lages."
        )
      )
    );
  }

  function busy(btn, on) {
    btn.disabled = on;
    btn.classList.toggle("is-loading", on);
  }

  /** One way in: icon, title, one line on how, the control, its button. */
  function sourceCard(iconName, title, desc, body, action, main) {
    return h(
      "section.card.bk-source" + (main ? ".bk-source--main" : ""),
      null,
      h("header.bk-source__head", null, h("span.bk-source__icon", null, BULK.ui.icon(iconName, 18)), h("h3.bk-source__title", null, title)),
      h("p.bk-hint.bk-source__desc", null, desc),
      h("div.bk-source__body", null, body),
      h("div.bk-source__foot", null, action)
    );
  }

  /** Build the start screen into `host`. */
  function buildStart(host) {
    var ui = BULK.ui;
    startDom.kicker = h("p.overline.page-head__eyebrow");
    startDom.templateLabel = h("span");
    startDom.template = h("a.btn.btn--secondary", { download: "" }, ui.icon("download"), startDom.templateLabel);
    startDom.guide = h("details.bk-guide");
    var linkInput = h("input.bk-input", {
      type: "url",
      placeholder: "https://docs.google.com/spreadsheets/d/…",
      spellcheck: "false",
      "aria-label": "Lenke til Google Sheets",
    });
    var linkBtn = h("button.btn-primary.bk-btn-load", { type: "button" }, h("span.fetch-spinner", { "aria-hidden": "true" }), h("span", null, "Hent arket"));
    // The link's problem, under the field: a toast is gone before the fix is read.
    var linkError = h("p.bk-field-error", { id: "bk-sheet-url-error", role: "alert", hidden: true });
    var showLinkError = function (message) {
      linkError.textContent = message;
      linkError.hidden = false;
      linkInput.setAttribute("aria-invalid", "true");
      linkInput.setAttribute("aria-describedby", linkError.id);
    };
    var clearLinkError = function () {
      if (linkError.hidden) return;
      linkError.hidden = true;
      linkInput.removeAttribute("aria-invalid");
      linkInput.removeAttribute("aria-describedby");
    };
    linkInput.addEventListener("input", clearLinkError);
    var runLink = function () {
      var url = linkInput.value.trim();
      var problem = sheetLinkProblem(url);
      if (problem) {
        showLinkError(problem);
        linkInput.focus();
        return;
      }
      // The server wants the scheme; a link copied without it is still the sheet.
      if (!/^https?:\/\//i.test(url)) url = linkInput.value = "https://" + url;
      clearLinkError();
      busy(linkBtn, true);
      fromUrl(url)
        .catch(function (err) { showLinkError(explainSheetError(err.message)); })
        .then(function () { busy(linkBtn, false); });
    };
    linkBtn.addEventListener("click", runLink);
    linkInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        runLink();
      }
    });

    var fileInput = h("input", { type: "file", accept: ".xlsx,.csv,.tsv,.txt,text/csv", hidden: true });
    var drop = h(
      "div.bk-drop",
      { tabindex: "0", role: "button", "aria-label": "Last opp regneark" },
      ui.icon("upload", 20),
      h("b", null, "Slipp en fil her"),
      h("span", null, "eller klikk for å velge"),
      h("small", null, ".xlsx · .csv · .tsv")
    );
    var fileBtn = h("button.btn.btn--secondary.bk-btn-load", { type: "button" }, h("span.fetch-spinner", { "aria-hidden": "true" }), h("span", null, "Velg fil …"));
    var runFile = function (file) {
      if (!file) return;
      drop.classList.add("is-loading");
      busy(fileBtn, true);
      fromFile(file)
        .catch(function (err) { toast(err.message, "err"); })
        .then(function () {
          drop.classList.remove("is-loading");
          busy(fileBtn, false);
          fileInput.value = "";
        });
    };
    drop.addEventListener("click", function () { fileInput.click(); });
    fileBtn.addEventListener("click", function () { fileInput.click(); });
    drop.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener("change", function () { runFile(fileInput.files[0]); });
    ["dragenter", "dragover"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) {
        e.preventDefault();
        drop.classList.add("is-drag");
      });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) {
        e.preventDefault();
        drop.classList.remove("is-drag");
      });
    });
    drop.addEventListener("drop", function (e) {
      runFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });

    var paste = h("textarea.bk-input.bk-paste", {
      rows: 4,
      placeholder: "Lim inn her (⌘V / Ctrl+V)",
      "aria-label": "Lim inn celler",
    });
    var pasteBtn = h("button.btn.btn--secondary.bk-btn-load", { type: "button" }, h("span.fetch-spinner", { "aria-hidden": "true" }), h("span", null, "Bruk cellene"));
    pasteBtn.addEventListener("click", function () {
      if (!paste.value.trim()) {
        toast("Lim inn cellene først", "err");
        paste.focus();
        return;
      }
      busy(pasteBtn, true);
      fromText(paste.value)
        .catch(function (err) { toast(err.message, "err"); })
        .then(function () { busy(pasteBtn, false); });
    });

    var demoBtn = h("button.btn.btn--secondary.bk-btn-load", { type: "button" }, h("span.fetch-spinner", { "aria-hidden": "true" }), h("span", null, "Prøv med eksempeldata"));
    demoBtn.addEventListener("click", function () {
      busy(demoBtn, true);
      fromDemo()
        .catch(function (err) { toast(err.message, "err"); })
        .then(function () { busy(demoBtn, false); });
    });

    host.appendChild(
      h(
        "div.page.bk-start",
        null,
        h(
          "header.page-head",
          null,
          h(
            "div.page-head__text",
            null,
            startDom.kicker,
            h("h1.page-head__title", null, "Mange bannere fra ett regneark"),
            h(
              "p.page-head__desc",
              null,
              "Én rad per banner: overskrift og bildelenke. Verktøyet henter bildene, velger tekststørrelse for hvert format og lager alt i én ZIP – du kontrollerer og justerer før nedlasting."
            )
          )
        ),
        h(
          "section.bk-step",
          { "aria-labelledby": "bk-step-product" },
          h(
            "div.bk-step__head",
            null,
            h("h2.bk-step__title", { id: "bk-step-product" }, h("span.step", null, "1"), "Velg produkt"),
            productSwitch(),
            h("p.bk-step__desc", null, "Bestemmer formatene og hvilke kolonner arket leses med.")
          )
        ),
        h(
          "section.bk-step",
          { "aria-labelledby": "bk-step-sheet" },
          h(
            "div.bk-step__head",
            null,
            h("h2.bk-step__title", { id: "bk-step-sheet" }, h("span.step", null, "2"), "Hent regnearket"),
            h("p.bk-step__desc", null, "Velg én av tre måter – alle gir det samme resultatet.")
          ),
          h(
            "div.bk-sources",
            null,
            sourceCard(
              "link",
              "Google Sheets-lenke",
              "Lim inn lenken til arket. Lenken til en bestemt fane virker – den fanen brukes.",
              [linkInput, linkError, h("p.bk-hint", null, "Arket må være delt: Del → «Alle med lenken» → Leser.")],
              linkBtn,
              true
            ),
            sourceCard("upload", "Last opp fil", "Excel eller CSV fra maskinen din, maks 5 MB.", [drop, fileInput], fileBtn),
            sourceCard("clipboard", "Lim inn celler", "Merk cellene i Google Sheets – med overskriftsraden – og kopier dem.", paste, pasteBtn)
          ),
          h(
            "div.bk-start__foot",
            null,
            h("p.bk-start__foottext", null, h("b", null, "Har du ikke et ark ennå? "), "Start fra malen, eller se hvordan det virker med eksempeldata."),
            h("div.bk-start__footacts", null, startDom.template, demoBtn)
          )
        ),
        startDom.guide
      )
    );
    renderStartProduct();
  }

  // The start screen's product-dependent parts, redrawn on a switch.
  var startDom = {};
  function renderStartProduct() {
    var label = window.BULK_PRODUCTS.get(state.product).label;
    startDom.kicker.textContent = label + " · Bulk";
    startDom.template.href = "/api/bulk/template.csv?product=" + encodeURIComponent(state.product);
    startDom.templateLabel.textContent = "Last ned mal for " + label + " (CSV)";
    var next = guide();
    if (startDom.guide.open) next.open = true;
    startDom.guide.replaceWith(next);
    startDom.guide = next;
  }

  /**
   * Houseads | ReadPeak | Norsk Tipping. With rows loaded, a switch keeps
   * them and checks them again against the new product's formats, after
   * asking: sizes set by hand belong to the old formats and are dropped.
   */
  function productSwitch() {
    var P = window.BULK_PRODUCTS;
    var wrap = BULK.ui.seg(
      P.ORDER.map(function (id) { return [id, P.get(id).label]; }),
      state.product,
      function (id) {
        if (id === state.product) return;
        if (state.rows.length) {
          var ok = confirm(
            "Lage " + P.get(id).label + " av dette arket? Radene beholdes og sjekkes på nytt for " +
              P.get(id).label + "-formatene. Tekststørrelser satt for hånd nullstilles."
          );
          if (!ok) return syncSwitches();
        }
        store.setProduct(id);
      },
      "Produkt"
    );
    wrap.classList.add("bk-product");
    switches.push(wrap);
    return wrap;
  }

  // Every product switch on the page (start screen, toolbar) shows the same.
  var switches = [];
  function syncSwitches() {
    switches.forEach(function (wrap) {
      Array.prototype.forEach.call(wrap.children, function (b) {
        var on = b.dataset.val === state.product;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    });
  }

  store.on(function (what) {
    if (what !== "product") return;
    syncSwitches();
    if (startDom.guide) renderStartProduct();
  });

  BULK.source = {
    buildStart: buildStart,
    productSwitch: productSwitch,
    fromUrl: fromUrl,
    reload: reload,
    queueImage: queueImage,
    setImageUrl: setImageUrl,
    uploadImage: uploadImage,
    retryFailed: retryFailed,
    refetchImage: refetchImage,
    checkRestoredImages: checkRestoredImages,
    imageGone: imageGone,
    pendingImages: pendingImages,
    toast: toast,
    readJson: readJson,
  };
})();
