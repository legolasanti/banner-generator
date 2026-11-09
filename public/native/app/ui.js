/* =========================================================================
   app/ui.js — small UI building blocks for Native Premium, on top of the
   Wallpaper editor's helpers (WPE.util: h, icon, toast, popover).

   Dialogs are built here rather than with alert()/confirm()/prompt(): those
   block the page, look foreign and cannot hold a form.
   ========================================================================= */
(function () {
  "use strict";

  var NP = (window.NP = window.NP || {});
  var U = window.WPE.util;
  var h = U.h;

  function icon(name, size) {
    return U.icon(name, size || 16);
  }

  function button(label, opts) {
    var o = opts || {};
    var cls = "button.nx-btn" + (o.kind ? ".nx-btn--" + o.kind : "") + (o.small ? ".nx-btn--sm" : "") + (o.cls ? "." + o.cls : "");
    return h(
      cls,
      {
        type: o.type || "button",
        title: o.title || null,
        "aria-label": o.aria || (label ? null : o.title) || null,
        disabled: o.disabled || null,
        on: o.onClick ? { click: o.onClick } : null,
      },
      o.icon ? icon(o.icon, o.iconSize || 16) : null,
      label ? h("span", null, label) : null
    );
  }

  // Open dialogs, innermost last. Only the top one answers Escape and keeps
  // Tab inside itself; the ones under it wait until it is gone.
  var modals = [];

  var FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
  // Where focus lands first: an explicit [autofocus], else the first real
  // field or button (never a hidden file input, which would leave focus behind).
  var FIRST = "input:not([hidden]):not([type=file]):not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])";

  function visible(el) {
    if (el.closest("[hidden]") || !el.getClientRects().length) return false;
    // The content of a closed <details> still has boxes but cannot take focus.
    var shut = el.closest("details:not([open])");
    return !shut || !!el.closest("summary");
  }

  function focusables(root, selector) {
    return Array.prototype.filter.call(root.querySelectorAll(selector || FOCUSABLE), visible);
  }

  function firstFocus(box) {
    var auto = focusables(box, "[autofocus]")[0];
    if (auto) return auto;
    // Body and footer before the close button in the head.
    var parts = box.querySelectorAll(".nx-modal__body, .nx-modal__foot");
    for (var i = 0; i < parts.length; i++) {
      var el = focusables(parts[i], FIRST)[0];
      if (el) return el;
    }
    return box;
  }

  // Bubble phase on purpose: an open popover (WPE.util) takes Escape in the
  // capture phase and stops it there, so it closes alone.
  document.addEventListener("keydown", function (e) {
    var top = modals[modals.length - 1];
    if (!top) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      top.close();
    } else if (e.key === "Tab") {
      top.trap(e);
    }
  });

  /**
   * A modal dialog. Returns { node, close }. Closes on Escape and on the
   * backdrop; focus moves into it, Tab stays inside, and focus goes back to
   * where it was on close. Dialogs stack: Escape closes the top one only.
   */
  function modal(opts) {
    var o = opts || {};
    var before = document.activeElement;
    var closed = false;
    var backdrop = h("div.nx-modal-bg");
    var box = h(
      "div.nx-modal" + (o.wide ? ".nx-modal--wide" : "") + (o.full ? ".nx-modal--full" : ""),
      { role: "dialog", "aria-modal": "true", "aria-label": o.title || "Dialog", tabindex: "-1" },
      h(
        "div.nx-modal__head",
        null,
        h("h2", null, o.title || ""),
        button("", { icon: "x", kind: "ghost", title: "Lukk", onClick: function () { close(); } })
      ),
      h("div.nx-modal__body", null, o.body),
      o.actions && o.actions.length ? h("div.nx-modal__foot", null, o.actions) : null
    );
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
    requestAnimationFrame(function () {
      backdrop.classList.add("is-in");
      if (!closed && !box.contains(document.activeElement)) firstFocus(box).focus();
    });
    backdrop.addEventListener("pointerdown", function (e) {
      if (e.target === backdrop && !o.sticky) close();
    });

    // Tab from the last control goes to the first and back; focus that has
    // slipped out (e.g. onto the page behind) is brought back in.
    function trap(e) {
      var list = focusables(box);
      if (!list.length) {
        e.preventDefault();
        box.focus();
        return;
      }
      var first = list[0];
      var last = list[list.length - 1];
      var at = document.activeElement;
      // A popover opened from the dialog lives outside it: leave it be.
      if (at && at.closest && at.closest(".wp-pop")) return;
      if (!box.contains(at) || at === box) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && at === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    }

    var entry = { close: function () { close(); }, trap: trap };
    modals.push(entry);

    function close(result) {
      if (closed) return;
      closed = true;
      var wasTop = modals[modals.length - 1] === entry;
      modals.splice(modals.indexOf(entry), 1);
      backdrop.classList.remove("is-in");
      setTimeout(function () { backdrop.remove(); }, 180);
      // Back to the control that opened this dialog. If that is gone (a menu
      // that closed), into the dialog below, so focus never drops to <body>.
      if (wasTop) {
        var under = modals[modals.length - 1];
        if (before && before.isConnected && before !== document.body && before.focus) before.focus();
        else if (under) under.focusIn();
      }
      if (o.onClose) o.onClose(result);
    }
    entry.focusIn = function () { firstFocus(box).focus(); };
    return { node: box, close: close };
  }

  /** A yes/no question. Resolves true/false. */
  function confirmDialog(title, text, okLabel, danger) {
    return new Promise(function (resolve) {
      var answered = false;
      var m = modal({
        title: title,
        body: h("p.nx-muted", null, text),
        onClose: function () {
          if (!answered) resolve(false);
        },
        actions: [
          button("Avbryt", { kind: "ghost", onClick: function () { m.close(); } }),
          button(okLabel || "OK", {
            kind: danger ? "danger" : "primary",
            onClick: function () {
              answered = true;
              resolve(true);
              m.close();
            },
          }),
        ],
      });
    });
  }

  /** Ask for one line of text. Resolves the text, or null. */
  function promptDialog(title, label, value, okLabel) {
    return new Promise(function (resolve) {
      var answered = false;
      var input = h("input.nx-input", { type: "text", value: value || "", autofocus: true });
      var m;
      function ok() {
        answered = true;
        resolve(input.value.trim());
        m.close();
      }
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") ok();
      });
      m = modal({
        title: title,
        body: h("label.nx-field", null, h("span.nx-field__label", null, label), input),
        onClose: function () {
          if (!answered) resolve(null);
        },
        actions: [button("Avbryt", { kind: "ghost", onClick: function () { m.close(); } }), button(okLabel || "OK", { kind: "primary", onClick: ok })],
      });
    });
  }

  /** Segmented control: [[value, label, icon?]] → node with .set(value). */
  function segmented(options, value, onChange, opts) {
    var o = opts || {};
    var node = h("div.nx-seg" + (o.small ? ".nx-seg--sm" : ""), { role: "group", "aria-label": o.label || null });
    var buttons = options.map(function (opt) {
      var b = h(
        "button.nx-seg__btn",
        {
          type: "button",
          title: opt[3] || opt[1],
          "aria-pressed": String(opt[0] === value),
          on: {
            click: function () {
              set(opt[0]);
              onChange(opt[0]);
            },
          },
        },
        opt[2] ? icon(opt[2], 16) : null,
        opt[1] && !o.iconOnly ? h("span", null, opt[1]) : null
      );
      b.dataset.value = opt[0];
      node.appendChild(b);
      return b;
    });
    function set(v) {
      buttons.forEach(function (b) {
        b.setAttribute("aria-pressed", String(b.dataset.value === v));
      });
    }
    node.set = set;
    return node;
  }

  /** The smallest variant of an image that is at least `want` px wide. */
  function thumb(meta, id, want) {
    if (!id) return "";
    var ws = (meta && meta.widths) || [];
    if (!ws.length) return NP.api.assetUrl(id, 0);
    var w = ws[ws.length - 1];
    for (var i = 0; i < ws.length; i++) {
      if (ws[i] >= (want || 480)) {
        w = ws[i];
        break;
      }
    }
    return NP.api.assetUrl(id, w);
  }

  var RTF = typeof Intl !== "undefined" && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat("nb", { numeric: "auto" }) : null;

  function when(iso) {
    var t = Date.parse(iso);
    if (!t) return "";
    var diff = (t - Date.now()) / 1000;
    var abs = Math.abs(diff);
    if (RTF) {
      if (abs < 60) return "akkurat nå";
      if (abs < 3600) return RTF.format(Math.round(diff / 60), "minute");
      if (abs < 86400) return RTF.format(Math.round(diff / 3600), "hour");
      if (abs < 7 * 86400) return RTF.format(Math.round(diff / 86400), "day");
    }
    return new Date(t).toLocaleDateString("nb-NO", { day: "numeric", month: "short", year: "numeric" });
  }

  function money(usd) {
    if (!usd) return "0 kr";
    var nok = usd * 10.8;
    return (nok < 1 ? nok.toFixed(2) : nok.toFixed(1)).replace(".", ",") + " kr";
  }

  function spinner() {
    return h("span.nx-spin", { "aria-hidden": "true" });
  }

  /** Empty (or failed) state: icon tile, title, one sentence, one action. */
  function empty(iconName, title, text, action) {
    return h(
      "div.nx-empty.empty-state" + (iconName === "circle-alert" ? ".is-error" : ""),
      null,
      h("span.empty-state__icon", { "aria-hidden": "true" }, icon(iconName, 24)),
      h("h3.empty-state__title", null, title),
      text ? h("p.empty-state__text", null, text) : null,
      action ? h("div.empty-state__actions", null, action) : null
    );
  }

  /**
   * What a template or saved page is made of: "N seksjoner" and a quiet strip
   * of the section icons, in page order, each with its name as a tooltip.
   */
  function sectionStrip(sections) {
    var B = window.NativeSchema.BLOCKS;
    var list = sections || [];
    return h(
      "span.nx-secstrip",
      null,
      h("span.nx-secstrip__n", null, list.length + (list.length === 1 ? " seksjon" : " seksjoner")),
      h("span.nx-secstrip__icons", { "aria-hidden": "true" }, list.map(function (sec, i) {
        var b = B[sec.type];
        return h("span.nx-secstrip__icon", { title: (i + 1) + ". " + (b ? b.label : sec.type) }, icon(b ? b.icon : "square", 14));
      }))
    );
  }

  /** The title block of a list page: title, what the page is for, primary action. */
  function pageHead(title, desc, action) {
    return h(
      "header.page-head",
      null,
      h("div.page-head__text", null, h("h1.page-head__title", null, title), desc ? h("p.page-head__desc", null, desc) : null),
      action ? h("div.page-head__actions", null, action) : null
    );
  }

  function copyText(text, what) {
    var done = function () { U.toast((what || "Teksten") + " er kopiert", "ok"); };
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(done, function () { U.toast("Kunne ikke kopiere", "err"); });
    } else {
      var ta = h("textarea", { style: { position: "fixed", opacity: "0" } });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        done();
      } catch (_) {
        U.toast("Kunne ikke kopiere", "err");
      }
      ta.remove();
    }
  }

  NP.ui = {
    h: h,
    icon: icon,
    clear: U.clear,
    toast: U.toast,
    popover: U.popover,
    closePopover: U.closePopover,
    debounce: U.debounce,
    button: button,
    modal: modal,
    confirm: confirmDialog,
    prompt: promptDialog,
    segmented: segmented,
    thumb: thumb,
    when: when,
    money: money,
    spinner: spinner,
    empty: empty,
    pageHead: pageHead,
    sectionStrip: sectionStrip,
    copyText: copyText,
  };
})();
