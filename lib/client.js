window.__ModuleLoader__.load({
  id: "dsh-lazy-tools-lite",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");
    const h = React.createElement;
    const { useEffect, useState, useCallback } = React;
    const API_BASE = "plugins/dsh-lazy-tools-lite";

    function apiUrl(p) {
      return new URL((API_BASE + "/" + p).replace(/^\/+/, ""), document.baseURI).toString();
    }

    async function api(p, options) {
      try {
        const r = await fetch(apiUrl(p), {
          credentials: "same-origin",
          ...options,
          headers: options && options.body ? { "Content-Type": "application/json", accept: "application/json" } : { accept: "application/json" },
        });
        const text = await r.text();
        let j = null;
        try { j = JSON.parse(text); } catch { /* ignore */ }
        if (!j || typeof j !== "object") return { ok: false, error: "网络返回异常，请稍后重试。" };
        return j;
      } catch {
        return { ok: false, error: "连接本地服务失败，请稍后再试。" };
      }
    }

    function SettingsPage() {
      const [data, setData] = useState(null);
      const [selected, setSelected] = useState(() => new Set());
      const [query, setQuery] = useState("");
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [message, setMessage] = useState(null);

      const load = useCallback(async () => {
        setLoading(true);
        const r = await api("settings");
        setLoading(false);
        if (!r.ok) {
          setMessage({ type: "error", text: r.error || "读取设置失败。" });
          return;
        }
        setData(r);
        setSelected(new Set((r.tools || []).filter((t) => t.resident || t.protected).map((t) => t.name)));
        setMessage(null);
      }, []);

      useEffect(() => { void load(); }, [load]);

      const keyword = query.trim().toLowerCase();
      const tools = (data && Array.isArray(data.tools) ? data.tools : []).filter((t) => {
        if (!keyword) return true;
        return t.name.toLowerCase().includes(keyword) || String(t.description || "").toLowerCase().includes(keyword);
      });

      function toggle(name) {
        const tool = data && data.tools ? data.tools.find((t) => t.name === name) : null;
        if (!tool || tool.protected || !data.enabled) return;
        setSelected((prev) => {
          const next = new Set(prev);
          if (next.has(name)) next.delete(name);
          else next.add(name);
          return next;
        });
        setMessage(null);
      }

      async function enable() {
        if (!data || saving) return;
        const residentTools = Array.from(new Set([...(data.defaultResident || []), ...(data.protectedNames || [])]));
        setSaving(true);
        setMessage(null);
        const r = await api("settings", { method: "POST", body: JSON.stringify({ residentTools, enable: true }) });
        setSaving(false);
        if (!r.ok) {
          setMessage({ type: "error", text: r.error || "启用失败。" });
          return;
        }
        await load();
        setMessage({ type: "ok", text: "已启用工具懒加载。" });
      }

      async function save(reset) {
        if (!data || saving || !data.enabled) return;
        const residentTools = reset
          ? Array.from(new Set([...(data.defaultResident || []), ...(data.protectedNames || [])]))
          : Array.from(selected);
        setSaving(true);
        setMessage(null);
        const r = await api("settings", { method: "POST", body: JSON.stringify({ residentTools }) });
        setSaving(false);
        if (!r.ok) {
          setMessage({ type: "error", text: r.error || "保存失败。" });
          return;
        }
        await load();
        setMessage({ type: "ok", text: reset ? "已恢复默认常驻工具。" : "常驻工具设置已保存。" });
      }

      const pageStyle = { padding: "20px 24px", maxWidth: "860px", color: "var(--dsw-alias-label-primary,#1f2329)", fontSize: "14px", lineHeight: "1.6" };
      const muted = { color: "var(--dsw-alias-label-secondary,#646a73)", fontSize: "13px" };
      const box = { border: "1px solid var(--dsw-alias-border-l2,#d9dce3)", borderRadius: "12px", padding: "14px 16px", background: "var(--dsw-alias-bg-layer-1,#fff)", marginBottom: "14px" };
      const button = { font: "inherit", fontSize: "13px", padding: "7px 14px", borderRadius: "8px", border: "1px solid var(--dsw-alias-border-l2,#d9dce3)", background: "var(--dsw-alias-bg-layer-2,#f5f6f8)", color: "var(--dsw-alias-label-primary,#1f2329)", cursor: "pointer" };
      const primary = { ...button, background: "var(--dsw-alias-brand-primary,#3b6ef6)", borderColor: "var(--dsw-alias-brand-primary,#3b6ef6)", color: "#fff", fontWeight: 600 };
      const disabled = { ...primary, opacity: 0.55, cursor: "not-allowed" };

      return h("div", { style: pageStyle },
        h("h2", { style: { margin: "0 0 6px", fontSize: "20px", fontWeight: 600 } }, "工具懒加载"),
        h("p", { style: { ...muted, margin: "0 0 16px" } }, "勾选需要始终常驻、不被隐藏的工具。受保护的工具始终可见；保存后写入当前 profile 的插件配置。"),
        loading ? h("p", { style: muted }, "正在读取工具列表…") : null,
        message ? h("div", { role: "status", style: { padding: "10px 12px", marginBottom: "12px", borderRadius: "8px", border: "1px solid " + (message.type === "ok" ? "var(--dsw-alias-state-success-primary,#1a7f37)" : "var(--dsw-alias-state-error-primary,#d13438)"), background: "var(--dsw-alias-bg-layer-2,#f5f6f8)" } }, message.text) : null,
        data ? h("div", null,
          !data.enabled ? h("p", { style: { ...muted, marginBottom: "12px" } }, "工具懒加载当前已关闭；请先点击“启用工具懒加载”，启用后再选择常驻工具。") : null,
          !data.canEdit ? h("p", { style: { ...muted, marginBottom: "12px" } }, "当前 profile 不支持通过设置页保存配置。") : null,
          h("div", { style: { ...box, display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" } },
            h("label", { style: { flex: "1 1 260px" } },
              h("span", { style: { display: "block", ...muted, marginBottom: "4px" } }, "搜索工具"),
              h("input", { type: "search", value: query, onChange: (e) => setQuery(e.target.value), placeholder: "工具名或说明", style: { width: "100%", boxSizing: "border-box", font: "inherit", padding: "7px 10px", borderRadius: "8px", border: "1px solid var(--dsw-alias-border-l2,#d9dce3)", background: "var(--dsw-alias-bg-layer-2,#f5f6f8)", color: "var(--dsw-alias-label-primary,#1f2329)" } })
            ),
            h("button", { type: "button", style: button, disabled: saving, onClick: () => void load() }, "刷新")
          ),
          h("div", { style: { ...box, maxHeight: "380px", overflowY: "auto", padding: "6px 12px" } },
            tools.length === 0 ? h("p", { style: muted }, "没有匹配的工具。") : tools.map((tool) => h("label", { key: tool.name, style: { display: "flex", alignItems: "flex-start", gap: "10px", padding: "10px 2px", borderBottom: "1px solid var(--dsw-alias-border-l1,#e1e4e8)", cursor: tool.protected ? "default" : "pointer" } },
              h("input", { type: "checkbox", checked: tool.protected || selected.has(tool.name), disabled: tool.protected || saving || !data.enabled, onChange: () => toggle(tool.name), style: { marginTop: "4px" } }),
              h("span", { style: { minWidth: 0 } },
                h("span", { style: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" } },
                  h("strong", { style: { fontSize: "13px", overflowWrap: "anywhere" } }, tool.name),
                  tool.protected ? h("span", { style: { ...muted, fontSize: "12px" } }, "始终可见") : null
                ),
                tool.description ? h("span", { style: { display: "block", ...muted, fontSize: "12px", marginTop: "2px", overflowWrap: "anywhere" } }, tool.description) : null
              )
            ))
          ),
          data.enabled ? h("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap" } },
            h("button", { type: "button", style: saving || !data.canEdit ? disabled : primary, disabled: saving || !data.canEdit, onClick: () => void save(false) }, saving ? "保存中…" : "保存常驻设置"),
            h("button", { type: "button", style: saving || !data.canEdit ? disabled : button, disabled: saving || !data.canEdit, onClick: () => void save(true) }, "恢复默认")
          ) : h("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap" } },
            h("button", { type: "button", style: saving || !data.canEdit ? disabled : primary, disabled: saving || !data.canEdit, onClick: () => void enable() }, saving ? "处理中…" : "启用工具懒加载")
          )
        ) : null
      );
    }

    function apply(ctx) {
      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "dsh-lazy-tools-lite",
        order: 37,
        label: () => "工具懒加载",
      }, SettingsPage));
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    exports.name = "dsh-lazy-tools-lite-client";
    return module.exports;
  }
});
