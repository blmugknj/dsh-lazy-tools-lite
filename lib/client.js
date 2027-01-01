window.__ModuleLoader__.load({
  id: "dsh-lazy-tools-lite",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");
    const h = React.createElement;
    const { useEffect, useState, useCallback } = React;
    const TOOLS_API = "plugins/dsh-lazy-tools-lite";
    const SKILLS_API = "plugins/dsh-lazy-skills";

    function apiUrl(path) {
      return new URL(path.replace(/^\/+/, ""), document.baseURI).toString();
    }

    async function request(url, options) {
      try {
        const r = await fetch(apiUrl(url), {
          credentials: "same-origin",
          ...options,
          headers: options && options.body
            ? { "Content-Type": "application/json", accept: "application/json" }
            : { accept: "application/json" },
        });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        if (!json || typeof json !== "object") return { ok: false, error: "网络返回异常，请稍后重试。" };
        return json;
      } catch {
        return { ok: false, error: "连接本地服务失败，请稍后再试。" };
      }
    }

    const toolsApi = (path, options) => request(TOOLS_API + "/" + path, options);
    const skillsApi = (path, options) => request(SKILLS_API + "/" + path, options);

    const CSS = [
      ".ltl-page{max-width:920px;margin:0 auto;padding:24px 28px;color:var(--dsw-alias-label-primary,#1f2329);font-size:14px;line-height:1.55}",
      ".ltl-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:18px}",
      ".ltl-title{margin:0;font-size:24px;font-weight:650;letter-spacing:-.01em}",
      ".ltl-sub{margin:6px 0 0;color:var(--dsw-alias-label-secondary,#646a73);font-size:13px}",
      ".ltl-tabs{display:flex;gap:4px;padding:4px;background:var(--dsw-alias-bg-layer-2,#f5f6f8);border:1px solid var(--dsw-alias-border-l2,#d9dce3);border-radius:12px;width:max-content;max-width:100%;margin-bottom:14px;overflow-x:auto}",
      ".ltl-tab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#646a73);font:inherit;font-weight:600;font-size:13px;padding:7px 16px;border-radius:9px;cursor:pointer;white-space:nowrap}",
      ".ltl-tab-on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2329);box-shadow:0 1px 3px rgba(0,0,0,.08)}",
      ".ltl-card{border:1px solid var(--dsw-alias-border-l2,#d9dce3);border-radius:14px;background:var(--dsw-alias-bg-layer-1,#fff);padding:16px 18px;margin-bottom:14px;box-shadow:0 1px 2px rgba(0,0,0,.03)}",
      ".ltl-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px}",
      ".ltl-search{flex:1 1 240px;font:inherit;padding:8px 11px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,#d9dce3);background:var(--dsw-alias-bg-layer-2,#f5f6f8);color:var(--dsw-alias-label-primary,#1f2329)}",
      ".ltl-list{max-height:420px;overflow:auto;margin:0 -6px}",
      ".ltl-item{display:flex;gap:10px;align-items:flex-start;padding:10px 8px;border-radius:9px;border-bottom:1px solid var(--dsw-alias-border-l1,#e1e4e8);cursor:pointer}",
      ".ltl-item:last-child{border-bottom:0}",
      ".ltl-item:hover{background:var(--dsw-alias-bg-layer-2,#f5f6f8)}",
      ".ltl-item-disabled{cursor:default;opacity:.75}",
      ".ltl-item input{margin-top:4px;accent-color:var(--dsw-alias-brand-primary,#3b6ef6)}",
      ".ltl-name{font-weight:600;font-size:13px;overflow-wrap:anywhere}",
      ".ltl-desc{display:block;color:var(--dsw-alias-label-secondary,#646a73);font-size:12px;margin-top:2px;overflow-wrap:anywhere}",
      ".ltl-badge{display:inline-block;margin-left:7px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;background:var(--dsw-alias-bg-layer-2,#eef2f7);color:var(--dsw-alias-label-secondary,#646a73);vertical-align:1px}",
      ".ltl-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}",
      ".ltl-btn{font:inherit;font-size:13px;padding:8px 15px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,#d9dce3);background:var(--dsw-alias-bg-layer-2,#f5f6f8);color:var(--dsw-alias-label-primary,#1f2329);cursor:pointer}",
      ".ltl-primary{border-color:var(--dsw-alias-brand-primary,#3b6ef6);background:var(--dsw-alias-brand-primary,#3b6ef6);color:#fff;font-weight:600}",
      ".ltl-btn:disabled{opacity:.5;cursor:not-allowed}",
      ".ltl-note{color:var(--dsw-alias-label-secondary,#646a73);font-size:12px;margin:0 0 12px}",
      ".ltl-empty{color:var(--dsw-alias-label-secondary,#646a73);font-size:13px;padding:18px 8px;text-align:center}",
      ".ltl-msg{padding:10px 12px;border-radius:9px;margin-bottom:12px;font-size:13px;border:1px solid var(--dsw-alias-border-l2,#d9dce3);background:var(--dsw-alias-bg-layer-2,#f5f6f8)}",
      ".ltl-msg-ok{border-color:var(--dsw-alias-state-success-primary,#1a7f37)}",
      ".ltl-msg-err{border-color:var(--dsw-alias-state-error-primary,#d13438)}",
    ].join("\n");

    function SettingsPage() {
      const [toolData, setToolData] = useState(null);
      const [skillData, setSkillData] = useState(null);
      const [tab, setTab] = useState("tools");
      const [toolSelected, setToolSelected] = useState(() => new Set());
      const [skillSelected, setSkillSelected] = useState(() => new Set());
      const [toolQuery, setToolQuery] = useState("");
      const [skillQuery, setSkillQuery] = useState("");
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [message, setMessage] = useState(null);

      const load = useCallback(async () => {
        setLoading(true);
        const [tools, skills] = await Promise.all([toolsApi("settings"), skillsApi("settings")]);
        setLoading(false);
        if (!tools.ok) {
          setMessage({ type: "error", text: tools.error || "读取工具设置失败。" });
          return;
        }
        setToolData(tools);
        setToolSelected(new Set((tools.tools || []).filter((t) => t.resident || t.protected).map((t) => t.name)));
        if (skills && skills.ok && Array.isArray(skills.skills)) {
          setSkillData(skills);
          setSkillSelected(new Set(skills.skills.filter((s) => s.resident).map((s) => s.name)));
        } else {
          setSkillData(null);
        }
      }, []);

      useEffect(() => { void load(); }, [load]);

      function toggleTool(name) {
        const tool = toolData && toolData.tools ? toolData.tools.find((t) => t.name === name) : null;
        if (!tool || tool.protected || !toolData.enabled) return;
        setToolSelected((prev) => {
          const next = new Set(prev);
          if (next.has(name)) next.delete(name); else next.add(name);
          return next;
        });
        setMessage(null);
      }

      function toggleSkill(name) {
        if (!skillData || !skillData.enabled || !skillData.canEdit) return;
        setSkillSelected((prev) => {
          const next = new Set(prev);
          if (next.has(name)) next.delete(name); else next.add(name);
          return next;
        });
        setMessage(null);
      }

      async function enableTools() {
        if (!toolData || saving) return;
        setSaving(true); setMessage(null);
        const residentTools = Array.from(new Set([...(toolData.defaultResident || []), ...(toolData.protectedNames || [])]));
        const r = await toolsApi("settings", { method: "POST", body: JSON.stringify({ residentTools, enable: true }) });
        setSaving(false);
        if (!r.ok) { setMessage({ type: "error", text: r.error || "启用失败。" }); return; }
        await load();
        setMessage({ type: "ok", text: "已启用工具懒加载。" });
      }

      async function saveTools(reset) {
        if (!toolData || saving || !toolData.enabled) return;
        const residentTools = reset
          ? Array.from(new Set([...(toolData.defaultResident || []), ...(toolData.protectedNames || [])]))
          : Array.from(toolSelected);
        setSaving(true); setMessage(null);
        const r = await toolsApi("settings", { method: "POST", body: JSON.stringify({ residentTools }) });
        setSaving(false);
        if (!r.ok) { setMessage({ type: "error", text: r.error || "保存失败。" }); return; }
        await load();
        setMessage({ type: "ok", text: reset ? "已恢复默认常驻工具。" : "工具常驻设置已保存。" });
      }

      async function saveSkills(reset) {
        if (!skillData || saving || !skillData.enabled || !skillData.canEdit) return;
        const residentSkills = reset ? [] : Array.from(skillSelected);
        setSaving(true); setMessage(null);
        const r = await skillsApi("settings", { method: "POST", body: JSON.stringify({ residentSkills }) });
        setSaving(false);
        if (!r.ok) { setMessage({ type: "error", text: r.error || "保存失败。" }); return; }
        await load();
        setMessage({ type: "ok", text: reset ? "已清空常驻技能。" : "技能常驻设置已保存。" });
      }

      const toolKeyword = toolQuery.trim().toLowerCase();
      const tools = (toolData && Array.isArray(toolData.tools) ? toolData.tools : []).filter((t) => !toolKeyword || t.name.toLowerCase().includes(toolKeyword) || String(t.description || "").toLowerCase().includes(toolKeyword));
      const skillKeyword = skillQuery.trim().toLowerCase();
      const skills = (skillData && Array.isArray(skillData.skills) ? skillData.skills : []).filter((s) => !skillKeyword || s.name.toLowerCase().includes(skillKeyword) || String(s.description || "").toLowerCase().includes(skillKeyword));
      const hasSkills = Boolean(skillData);
      const active = tab === "skills" && hasSkills ? "skills" : "tools";

      const tabs = [{ id: "tools", label: "工具", count: toolData ? tools.length : 0 }];
      if (hasSkills) tabs.push({ id: "skills", label: "技能", count: skills.length });

      function renderMessage() {
        if (!message) return null;
        return h("div", { className: "ltl-msg " + (message.type === "ok" ? "ltl-msg-ok" : "ltl-msg-err"), role: "status" }, message.text);
      }

      function renderToolPanel() {
        if (!toolData) return null;
        const listDisabled = saving || !toolData.enabled;
        return h("div", null,
          !toolData.enabled ? h("p", { className: "ltl-note" }, "工具懒加载当前已关闭；请先点击“启用工具懒加载”，启用后再选择常驻工具。") : null,
          !toolData.canEdit ? h("p", { className: "ltl-note" }, "当前 profile 不支持通过设置页保存配置。") : null,
          h("div", { className: "ltl-card" },
            h("div", { className: "ltl-toolbar" },
              h("input", { className: "ltl-search", type: "search", value: toolQuery, onChange: (e) => setToolQuery(e.target.value), placeholder: "搜索工具名或说明" }),
              h("button", { type: "button", className: "ltl-btn", disabled: saving, onClick: () => void load() }, "刷新")
            ),
            h("div", { className: "ltl-list" },
              tools.length === 0 ? h("div", { className: "ltl-empty" }, "没有匹配的工具。") : tools.map((tool) => h("label", { key: tool.name, className: "ltl-item" + (listDisabled || tool.protected ? " ltl-item-disabled" : "") },
                h("input", { type: "checkbox", checked: tool.protected || toolSelected.has(tool.name), disabled: tool.protected || listDisabled, onChange: () => toggleTool(tool.name) }),
                h("span", { style: { minWidth: 0 } },
                  h("span", { className: "ltl-name" }, tool.name, tool.protected ? h("span", { className: "ltl-badge" }, "始终可见") : null),
                  tool.description ? h("span", { className: "ltl-desc" }, tool.description) : null
                )
              ))
            )
          ),
          toolData.enabled ? h("div", { className: "ltl-actions" },
            h("button", { type: "button", className: "ltl-btn ltl-primary", disabled: saving || !toolData.canEdit, onClick: () => void saveTools(false) }, saving ? "保存中…" : "保存工具设置"),
            h("button", { type: "button", className: "ltl-btn", disabled: saving || !toolData.canEdit, onClick: () => void saveTools(true) }, "恢复默认")
          ) : h("div", { className: "ltl-actions" },
            h("button", { type: "button", className: "ltl-btn ltl-primary", disabled: saving || !toolData.canEdit, onClick: () => void enableTools() }, saving ? "处理中…" : "启用工具懒加载")
          )
        );
      }

      function renderSkillPanel() {
        if (!skillData) return null;
        const listDisabled = saving || !skillData.enabled || !skillData.canEdit;
        return h("div", null,
          !skillData.enabled ? h("p", { className: "ltl-note" }, "技能懒加载当前未启用（enabled/searchTool 关闭），请先在插件设置中启用后再保存常驻技能。") : null,
          !skillData.canEdit ? h("p", { className: "ltl-note" }, "当前 profile 不支持通过设置页保存配置。") : null,
          h("div", { className: "ltl-card" },
            h("div", { className: "ltl-toolbar" },
              h("input", { className: "ltl-search", type: "search", value: skillQuery, onChange: (e) => setSkillQuery(e.target.value), placeholder: "搜索技能名或说明" }),
              h("button", { type: "button", className: "ltl-btn", disabled: saving, onClick: () => void load() }, "刷新")
            ),
            h("div", { className: "ltl-list" },
              skills.length === 0 ? h("div", { className: "ltl-empty" }, "没有匹配的技能。") : skills.map((skill) => h("label", { key: skill.name, className: "ltl-item" + (listDisabled ? " ltl-item-disabled" : "") },
                h("input", { type: "checkbox", checked: skillSelected.has(skill.name), disabled: listDisabled, onChange: () => toggleSkill(skill.name) }),
                h("span", { style: { minWidth: 0 } },
                  h("span", { className: "ltl-name" }, skill.name, skill.resident ? h("span", { className: "ltl-badge" }, "常驻目录") : null),
                  skill.description ? h("span", { className: "ltl-desc" }, skill.description) : null
                )
              ))
            )
          ),
          h("div", { className: "ltl-actions" },
            h("button", { type: "button", className: "ltl-btn ltl-primary", disabled: saving || !skillData.enabled || !skillData.canEdit, onClick: () => void saveSkills(false) }, saving ? "保存中…" : "保存技能设置"),
            h("button", { type: "button", className: "ltl-btn", disabled: saving || !skillData.enabled || !skillData.canEdit, onClick: () => void saveSkills(true) }, "清空常驻技能")
          )
        );
      }

      return h("div", { className: "ltl-page" },
        h("style", null, CSS),
        h("div", { className: "ltl-head" },
          h("div", null,
            h("h2", { className: "ltl-title" }, "懒加载"),
            h("p", { className: "ltl-sub" }, "按需加载工具与技能，把必须常驻的项保留在上下文里。设置保存到当前 profile，升级插件不会覆盖。")
          )
        ),
        hasSkills ? h("div", { className: "ltl-tabs", role: "tablist", "aria-label": "懒加载设置" }, tabs.map((t) => h("button", { key: t.id, type: "button", role: "tab", "aria-selected": active === t.id, className: "ltl-tab" + (active === t.id ? " ltl-tab-on" : ""), onClick: () => { setTab(t.id); setMessage(null); } }, t.label, " · " + t.count))) : null,
        renderMessage(),
        loading ? h("div", { className: "ltl-empty" }, "正在读取设置…") : null,
        !loading && toolData ? (active === "skills" ? renderSkillPanel() : renderToolPanel()) : null
      );
    }

    function apply(ctx) {
      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "lazyload",
        order: 37,
        label: () => "懒加载",
      }, SettingsPage));
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    exports.name = "dsh-lazy-tools-lite-client";
    return module.exports;
  }
});
