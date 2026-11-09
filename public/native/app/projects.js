/* =========================================================================
   app/projects.js — the Native Premium start page: every project as a card
   (newest first), search and status filter, and "Ny Native Premium".

   A new project starts from one of three places: a built-in template or a
   saved page from the library, an empty page, or the AI wizard — and can
   take a brand kit's colours, fonts and logo from the first second.
   ========================================================================= */
(function () {
  "use strict";

  var NP = (window.NP = window.NP || {});
  var ui = NP.ui;
  var h = ui.h;
  var D = window.NativeDoc;
  var T = window.NativeTemplates;

  /**
   * "Ny Native Premium". opts.template preselects a built-in template (from
   * Bibliotek); called as a click handler, opts is the event and is ignored.
   */
  function newDialog(opts) {
    var preset = opts && typeof opts.template === "string" ? opts.template : "";
    var name = h("input.nx-input", { type: "text", placeholder: "F.eks. Ford Puma – høstkampanje", maxlength: 120 });
    var adv = h("input.nx-input", { type: "text", placeholder: "F.eks. Ford", maxlength: 80, autofocus: true, "aria-required": "true" });
    // Annonsør is required: it names the project and fills the disclosure label.
    var advErr = h("p.nx-err.nx-field__err", { id: "nx-new-adv-err", hidden: true }, "Skriv inn hvem annonsøren er.");
    function checkAdv() {
      var ok = !!adv.value.trim();
      adv.setAttribute("aria-invalid", String(!ok));
      if (ok) adv.removeAttribute("aria-describedby");
      else adv.setAttribute("aria-describedby", advErr.id);
      advErr.hidden = ok;
      return ok;
    }
    adv.addEventListener("input", function () {
      if (adv.getAttribute("aria-invalid") === "true") checkAdv();
    });
    var url = h("input.nx-input", { type: "url", placeholder: "https://www.ford.no/" });
    var kitSel = h("select.nx-input.nx-select");
    kitSel.appendChild(h("option", { value: "" }, "Standard (ingen merkevare)"));
    var start = preset ? "template" : "ai";
    var template = preset || "bil-premium";
    var tplBox = h("div");
    var kits = [];

    NP.api.brandKits().then(function (r) {
      kits = r.brandKits || [];
      kits.forEach(function (k) { kitSel.appendChild(h("option", { value: k.id }, k.name)); });
    });
    kitSel.addEventListener("change", function () {
      var k = kits.filter(function (x) { return x.id === kitSel.value; })[0];
      if (k && !adv.value) adv.value = k.advertiser.name || k.name;
      if (k && !url.value) url.value = k.advertiser.url || "";
      if (adv.getAttribute("aria-invalid") === "true") checkAdv();
    });

    var demoOn = h("input", { type: "checkbox", checked: true });
    var gal = NP.tplGallery.gallery({
      selected: template,
      onSelect: function (id) { template = id; },
      onUse: function () { create.click(); },
      useDemo: function () { return demoOn.checked; },
    });
    tplBox.appendChild(gal);
    // Pages saved to the library are templates too (no thumbnail).
    NP.api.library().then(function (r) {
      var pages = (r.items || []).filter(function (x) { return x.kind === "page"; });
      if (!pages.length) return;
      var row = h("div.nx-tplgrid");
      pages.forEach(function (it) {
        var b = h(
          "button.nx-tpl",
          { type: "button", on: { click: function () {
            template = it.id;
            gal.select(null);
            Array.prototype.forEach.call(row.children, function (n) { n.setAttribute("aria-pressed", String(n === b)); });
          } } },
          h("strong", null, it.name),
          h("span.nx-muted", null, it.description || it.category),
          ui.sectionStrip(it.sections)
        );
        row.appendChild(b);
      });
      tplBox.appendChild(h("h4.nx-group", null, "Fra biblioteket"));
      tplBox.appendChild(row);
    });

    var startSeg = ui.segmented(
      [["ai", "Med AI", "sparkles"], ["template", "Fra mal", "layout-template"], ["empty", "Tom side", "file-plus"]],
      start,
      function (v) {
        start = v;
        tplWrap.hidden = v !== "template";
        // The gallery needs the room; the plain form does not.
        m.node.classList.toggle("nx-modal--xl", v === "template");
      }
    );
    var tplWrap = h(
      "div.nx-field",
      { hidden: start !== "template" },
      h("div.nx-field__head", null, h("span.nx-field__label", null, "Mal"),
        h("label.nx-switch.nx-switch--sm", null, demoOn, h("span.nx-switch__track"), h("span", null, "Med demobilder"))),
      tplBox
    );

    var create = ui.button("Opprett", { kind: "primary", onClick: function () {
      if (!checkAdv()) {
        adv.focus();
        return;
      }
      var n = name.value.trim() || adv.value.trim() + " – Native Premium";
      create.disabled = true;
      NP.api.createProject({
        name: n,
        advertiser: { name: adv.value.trim(), url: D.safeUrl(url.value.trim()) },
        brandKit: kitSel.value || undefined,
        template: start === "template" ? template : undefined,
        demo: start === "template" ? demoOn.checked : undefined,
      }).then(function (r) {
        var p = r.project;
        // "Tom side" and "Med AI" start without the template's sections.
        var after = start === "template" ? Promise.resolve() : NP.api.saveProject(p.id, Object.assign({}, p, { pages: [Object.assign({}, p.pages[0], { sections: [] })] }), p.rev);
        return after.then(function () {
          m.close();
          location.hash = "#/p/" + p.id + (start === "ai" ? "/ai" : "");
        });
      }).catch(function (err) {
        create.disabled = false;
        ui.toast(err.message, "err");
      });
    } });

    var m = ui.modal({
      title: "Ny Native Premium",
      wide: true,
      body: h(
        "div.nx-stack",
        null,
        h("div.nx-grid2", null,
          h("label.nx-field", null, h("span.nx-field__label", null, "Annonsør", h("span.nx-req", { "aria-hidden": "true" }, "*")), adv, advErr),
          h("label.nx-field", null, h("span.nx-field__label", null, "Annonsørens nettside"), url)
        ),
        h("label.nx-field", null, h("span.nx-field__label", null, "Prosjektnavn"), name),
        h("label.nx-field", null, h("span.nx-field__label", null, "Merkevare (farger, skrifter, logo)"), kitSel),
        h("div.nx-field", null, h("span.nx-field__label", null, "Start"), startSeg),
        tplWrap,
        h("p.nx-help", null, "Med AI: lim inn Google Docs-briefen og Drive-mappen, svar på noen spørsmål, og få et utkast du redigerer videre.")
      ),
      actions: [ui.button("Avbryt", { kind: "ghost", onClick: function () { m.close(); } }), create],
    });
    if (preset) {
      m.node.classList.add("nx-modal--xl");
      // Bring the preselected template into view.
      setTimeout(function () {
        var sel = m.node.querySelector(".nx-tplgal__card.is-sel");
        if (sel) sel.scrollIntoView({ block: "center" });
      }, 60);
    }
  }

  /**
   * The card's "⋮" menu, as a real menu: the first item gets focus, the arrow
   * keys (and Home/End) move, Tab or Escape closes it and focus goes back to
   * the button that opened it.
   */
  function cardMenu(trigger, items) {
    if (trigger.getAttribute("aria-expanded") === "true") {
      ui.closePopover();
      return;
    }
    var buttons = items.map(function (it) {
      return h("button" + (it.danger ? ".is-danger" : ""), { type: "button", role: "menuitem", tabindex: "-1", on: { click: function () {
        ui.closePopover();
        it.run();
      } } }, ui.icon(it.icon, 15), " " + it.label);
    });
    var menu = h("div.nx-menu", { role: "menu", "aria-label": trigger.getAttribute("aria-label") }, buttons);
    menu.addEventListener("keydown", function (e) {
      var i = buttons.indexOf(document.activeElement);
      var next = null;
      if (e.key === "ArrowDown") next = buttons[(i + 1) % buttons.length];
      else if (e.key === "ArrowUp") next = buttons[(i - 1 + buttons.length) % buttons.length];
      else if (e.key === "Home") next = buttons[0];
      else if (e.key === "End") next = buttons[buttons.length - 1];
      else if (e.key === "Tab") {
        e.preventDefault();
        ui.closePopover();
        return;
      }
      if (!next) return;
      e.preventDefault();
      next.focus();
    });
    trigger.setAttribute("aria-expanded", "true");
    ui.popover(trigger, menu, { align: "right", onClose: function () {
      trigger.setAttribute("aria-expanded", "false");
      // The focused item has just been removed: focus back on the button.
      var at = document.activeElement;
      if ((!at || at === document.body || !at.isConnected) && trigger.isConnected) trigger.focus();
    } });
    buttons[0].focus();
  }

  function view(host) {
    var root = h("div.page.nx-page");
    var search = h("input.nx-input.nx-search", { type: "search", placeholder: "Søk i prosjekter …", "aria-label": "Søk i prosjekter" });
    var filter = "all";
    var grid = h("div.nx-cards");
    var all = [];

    root.appendChild(
      ui.pageHead(
        "Prosjekter",
        "Alle Native Premium-saker for ABC Nyheter. Lag en ny med AI, fra en mal eller fra en tom side.",
        ui.button("Ny Native Premium", { kind: "primary", icon: "plus", onClick: newDialog })
      )
    );
    var statusSeg = ui.segmented([["all", "Alle"], ["draft", "Utkast"], ["review", "Til gjennomgang"], ["approved", "Godkjent"], ["published", "Publisert"]], filter, function (v) { filter = v; draw(); }, { small: true, label: "Vis status" });
    root.appendChild(h("div.nx-page__tools", null, search, statusSeg));
    root.appendChild(grid);
    host.appendChild(root);
    search.addEventListener("input", ui.debounce(draw, 120));

    function card(p) {
      var placeholder = function () {
        return h("div.nx-card__ph", null, ui.icon("panel-top", 30));
      };
      // Small size first, then the original; when that is gone too (deleted
      // upload) the card shows the placeholder instead of an empty grey box.
      var thumb = p.thumb
        ? h("img", {
            src: NP.api.assetUrl(p.thumb, 480),
            alt: "",
            loading: "lazy",
            on: {
              error: function (e) {
                var img = e.target;
                if (!img.dataset.retried) {
                  img.dataset.retried = "1";
                  img.src = NP.api.assetUrl(p.thumb, 0);
                } else if (img.parentNode) {
                  img.parentNode.replaceChild(placeholder(), img);
                }
              },
            },
          })
        : placeholder();
      var menuBtn = ui.button("", { icon: "ellipsis-vertical", kind: "ghost", small: true, title: "Flere valg for «" + p.name + "»", onClick: function (e) {
        e.stopPropagation();
        cardMenu(e.currentTarget, [
          { icon: "pencil", label: "Åpne", run: function () { location.hash = "#/p/" + p.id; } },
          { icon: "copy", label: "Lag kopi", run: function () {
            NP.api.duplicateProject(p.id).then(function () { ui.toast("Prosjektet er kopiert", "ok"); load(); }, function (err) { ui.toast(err.message, "err"); });
          } },
          { icon: "eye", label: "Forhåndsvis", run: function () { window.open(NP.api.previewUrl(p.id), "_blank", "noopener"); } },
          { icon: "trash", label: "Slett", danger: true, run: function () {
            ui.confirm("Slette «" + p.name + "»?", "Prosjektet flyttes til papirkurven på serveren (data/native/trash) og kan hentes tilbake av en administrator.", "Slett", true).then(function (ok) {
              if (!ok) return;
              NP.api.deleteProject(p.id).then(function () { ui.toast("Slettet", "ok"); load(); }, function (err) { ui.toast(err.message, "err"); });
            });
          } },
        ]);
      } });
      menuBtn.setAttribute("aria-haspopup", "menu");
      menuBtn.setAttribute("aria-expanded", "false");
      // The title link covers the whole card (::after); the menu sits outside
      // the link so opening it does not also open the project.
      return h(
        "article.nx-card",
        null,
        h("span.nx-card__img", null, thumb, h("span.nx-status.badge.is-" + p.status, null, D.STATUS_LABELS[p.status])),
        h("span.nx-card__body", null,
          h("span.nx-card__adv", null, p.advertiser || "Ukjent annonsør"),
          h("a.nx-card__name", { href: "#/p/" + p.id }, p.name),
          h("span.nx-card__foot", null,
            // Two steady lines: when, then what (a third would not fit the card).
            h("span.nx-card__meta", null,
              h("span", null, "Endret " + ui.when(p.updatedAt)),
              h("span", null, (p.owner ? p.owner + " · " : "") + p.sections + (p.sections === 1 ? " seksjon" : " seksjoner") + (p.pages > 1 ? ", " + p.pages + " varianter" : ""))),
            h("span.nx-card__menu", null, menuBtn))
        )
      );
    }

    function draw() {
      ui.clear(grid);
      var q = search.value.trim().toLowerCase();
      var list = all.filter(function (p) {
        if (filter !== "all" && p.status !== filter) return false;
        return !q || (p.name + " " + p.advertiser).toLowerCase().indexOf(q) !== -1;
      });
      if (!all.length) {
        grid.appendChild(ui.empty("sparkles", "Ingen prosjekter ennå", "Lag den første Native Premium-saken – med AI eller fra en mal.", ui.button("Ny Native Premium", { kind: "primary", icon: "plus", onClick: newDialog })));
        return;
      }
      if (!list.length) {
        grid.appendChild(ui.empty("search", "Ingen treff", "Ingen prosjekter passer søket og filteret.", ui.button("Nullstill søk og filter", { icon: "rotate-ccw", onClick: function () {
          search.value = "";
          filter = "all";
          statusSeg.set("all");
          draw();
          search.focus();
        } })));
        return;
      }
      list.forEach(function (p) { grid.appendChild(card(p)); });
    }

    function load() {
      ui.clear(grid);
      grid.appendChild(h("div.nx-loading", null, ui.spinner(), " Henter prosjekter …"));
      NP.api.projects().then(function (r) {
        all = r.projects;
        draw();
      }, function (err) {
        ui.clear(grid);
        grid.appendChild(ui.empty("circle-alert", "Kunne ikke hente prosjektene", err.message));
      });
    }
    load();
  }

  NP.projects = { view: view, newDialog: newDialog };
})();
