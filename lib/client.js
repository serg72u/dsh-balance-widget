window.__ModuleLoader__.load({
  id: "dsh-balance-widget",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");
    const { createPortal } = require("react-dom");
    const h = React.createElement;

    /** Адрес снимка: тот же, что регистрирует серверная половина. */
    const ENDPOINT = "/onec/balance";
    /** Период обновления: сервер кэширует ответ на минуту. */
    const REFRESH_MS = 180000;
    /** Узел-хост над строкой действий в футере сайдбара. */
    const HOST_ID = "dsh-balance-widget-host";

    /** Последний снимок остатка аккаунта DeepSeek. */
    const store = (() => {
      let state = { status: "idle", deepseek: null };
      let pending = null;
      let last = 0;
      let timer = 0;
      const listeners = new Set();
      const publish = next => { state = next; listeners.forEach(listener => listener()); };
      const load = force => {
        if (pending || (!force && Date.now() - last < 60000)) return pending;
        if (typeof document !== "undefined" && document.hidden) return pending;
        pending = fetch(ENDPOINT, { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15000) })
          .then(response => response.json().then(body => {
            if (response.ok && body?.ok) {
              last = Date.now();
              publish({ status: "ready", deepseek: body.deepseek ?? null });
            }
          }))
          .catch(() => { /* сохраняем последний снимок */ })
          .finally(() => { pending = null; });
        return pending;
      };
      return {
        load,
        getSnapshot: () => state,
        subscribe: listener => {
          listeners.add(listener);
          if (!timer) { void load(); timer = setInterval(() => void load(), REFRESH_MS); }
          return () => { listeners.delete(listener); if (!listeners.size) { clearInterval(timer); timer = 0; } };
        },
      };
    })();

    /** Символ валюты кошелька Platform. */
    function symbol(currency) {
      return currency === "USD" ? "$" : currency === "CNY" ? "¥" : "";
    }

    /** Сумма с двумя знаками. */
    function amount(total, currency) {
      if (typeof total !== "number" || !Number.isFinite(total)) return null;
      let text;
      try {
        text = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(total);
      } catch {
        text = total.toFixed(2);
      }
      const unit = symbol(currency);
      return unit ? unit + text : text + " " + currency;
    }

    /** Кошелёк для строки: сначала USD, иначе первый доступный. */
    function primary(wallets) {
      if (!Array.isArray(wallets) || !wallets.length) return null;
      return wallets.find(row => row.currency === "USD") ?? wallets[0];
    }

    /**
     * Состояние остатка: `figures` — все валюты кошелька в порядке USD, затем CNY.
     * Подсказка не выводится: суммы видны прямо в панели.
     */
    function describe(deepseek) {
      if (!deepseek) return { tone: "muted", figures: ["—"], figure: "—", label: "Остаток DeepSeek: нет данных" };
      if (deepseek.status === "signed-out") return { tone: "muted", figures: ["войти"], figure: "войти", label: "Аккаунт DeepSeek не подключён" };
      if (deepseek.status === "expired") return { tone: "warning", figures: ["сессия"], figure: "сессия", label: "Сессия DeepSeek истекла" };
      if (deepseek.status !== "ready") return { tone: "warning", figures: ["—"], figure: "—", label: "Остаток DeepSeek недоступен" };
      const normal = Array.isArray(deepseek.normal) ? deepseek.normal : [];
      // USD первой, затем остальные валюты кошелька — по одной сумме на валюту.
      const order = row => (row.currency === "USD" ? 0 : row.currency === "CNY" ? 1 : 2);
      const figures = [...normal]
        .sort((a, b) => order(a) - order(b))
        .map(row => amount(row.balance, row.currency))
        .filter(Boolean);
      if (!figures.length) return { tone: "muted", figures: ["0"], figure: "0", label: "Остаток DeepSeek пуст" };
      return {
        tone: "normal",
        figures,
        figure: figures[0],
        label: "Остаток DeepSeek: " + figures.join(" · "),
      };
    }

    /** Кнопка остатка: в широкой панели — все валюты, в узкой — первая. */
    function BalanceButton({ view, wide }) {
      const [hover, setHover] = React.useState(false);
      const tone = view.tone === "warning" ? "#d97706" : view.tone === "muted" ? "#7c8493" : "inherit";
      const figures = wide ? view.figures : [view.figure];
      return h("button", {
        type: "button",
        "aria-label": view.label,
        "data-balance-widget": true,
        onClick: () => void store.load(true),
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        style: {
          display: "inline-flex", alignItems: "center", gap: "6px",
          width: wide ? "100%" : "auto", justifyContent: wide ? "flex-start" : "center",
          padding: wide ? "6px 10px" : "4px 8px", margin: 0, border: "1px solid transparent", borderRadius: "8px",
          background: hover ? "rgba(127,127,127,0.12)" : "transparent",
          color: tone, font: "inherit", fontSize: "12px", cursor: "pointer",
          whiteSpace: "nowrap", maxWidth: "100%", boxSizing: "border-box",
        },
      },
        h("span", { "aria-hidden": "true", style: { opacity: 0.6, fontSize: "11px", letterSpacing: "0.02em" } }, "DS"),
        ...figures.map((text, index) => h("strong", {
          key: index,
          style: { fontWeight: 600 },
        }, (index > 0 ? "· " : "") + text)),
        wide ? h("span", { style: { opacity: 0.65, fontSize: "11px", marginLeft: "2px" } }, "DeepSeek") : null,
      );
    }

    /**
     * Остаток DeepSeek отдельной строкой над строкой действий RouterAI.
     *
     * Слот `sidebar.footer.action` — одна flex-строка без переноса, поэтому второй
     * виджет в ней встаёт рядом. Хост создаётся в `footArea` (колонка) перед строкой
     * действий и рисуется порталом; если хост найти не удалось, виджет остаётся в слоте.
     */
    function BalanceBadge(props) {
      const state = React.useSyncExternalStore(store.subscribe, store.getSnapshot);
      const view = describe(state.deepseek);
      const wide = props?.wide !== false;
      const [host, setHost] = React.useState(null);

      React.useEffect(() => {
        if (!wide || typeof document === "undefined") { setHost(null); return }
        const findActions = () => document.querySelector('[class*="footerActions"]');
        const place = () => {
          const actions = findActions();
          if (!actions || !actions.parentElement) { setHost(null); return }
          let node = document.getElementById(HOST_ID);
          if (!node) {
            node = document.createElement("div");
            node.id = HOST_ID;
            node.style.width = "100%";
            node.style.minWidth = "0";
          }
          // Всегда держим хост непосредственно перед строкой действий.
          if (actions.previousElementSibling !== node) actions.parentElement.insertBefore(node, actions);
          setHost(node);
        };
        place();
        // Панель может перерисоваться (смена ширины, перезагрузка слота) — поддерживаем место.
        const observer = new MutationObserver(() => { if (!document.getElementById(HOST_ID)) place() });
        observer.observe(document.body, { childList: true, subtree: true });
        return () => observer.disconnect();
      }, [wide]);

      if (!wide || host === null) return h(BalanceButton, { view, wide: false });
      return createPortal(h(BalanceButton, { view, wide: true }), host);
    }

    const inject = ["slots"];

    function apply(ctx) {
      ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
        name: "sidebar.footer.action",
        id: "balance-widget",
        order: -120,
      }, BalanceBadge));
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.BalanceBadge = BalanceBadge;
    return module.exports;
  }
});
