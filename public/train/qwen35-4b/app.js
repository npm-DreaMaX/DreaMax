/* Live training report. Data: one sanitised JSON bundle published every ~10 min (aggregate metrics only).
   Views: #report · #metrics · #methods. Override the data source with ?data=<url> (local preview). */
(function () {
  "use strict";
  // Same page, two feeds: the public site reads the sanitised bundle; the local dashboard (behind the SSH tunnel)
  // reads data/full.json, which adds raw metrics, real names, the sampler feed, notices and the private recipe.
  const PUBLIC = /(^|\.)(dreamax\.pages\.dev|pages\.dev)$/.test(location.hostname);
  const DATA_URL = new URLSearchParams(location.search).get("data") ||
    (PUBLIC ? "https://raw.githubusercontent.com/npm-DreaMaX/train-dashboard-data/main/qwen35-4b/data.json" : "data/full.json");
  const $ = (id) => document.getElementById(id);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const el = (t, c, h) => { const e = document.createElement(t); if (c) e.className = c; if (h != null) e.innerHTML = h; return e; };
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const S = { d: null, view: "report", group: null, q: "", err: null,
    prefs: Object.assign({ xMode: "step", smoothing: 0 }, JSON.parse(localStorage.getItem("dmx-q35") || "{}")) };
  const save = () => localStorage.setItem("dmx-q35", JSON.stringify(S.prefs));

  // ------------------------------------------------------------------ formats
  const KIND = [
    [/time$/, "dur"], [/(reward|groups\/(all_|mixed|hist)|mix\/|ratio|frac|rate|hit)/, "pct"],
    [/(tokens|tflops)/, "compact"], [/(groups\/(finished|trained)|curriculum|sandboxes|turns_max)/, "int"], [/sft\/lr/, "sci"],
  ];
  const kindOf = (tag) => { for (const [re, k] of KIND) if (re.test(tag)) return k; return "num"; };
  function fmt(v, kind) {
    if (v == null || !isFinite(v)) return "—";
    const a = Math.abs(v);
    switch (kind) {
      case "pct": { const p = 100 * v, ap = Math.abs(p); return (ap === 0 ? "0" : ap < 0.1 ? p.toPrecision(2) : ap < 10 ? p.toFixed(2) : p.toFixed(1)) + "%"; }
      case "int": return Math.round(v).toLocaleString("en-US");
      case "compact": return a >= 1e9 ? (v / 1e9).toFixed(2) + "B" : a >= 1e6 ? (v / 1e6).toFixed(2) + "M" : a >= 1e3 ? (v / 1e3).toFixed(1) + "k" : (+v.toPrecision(3)).toString();
      case "dur": return dur(v);
      case "sci": return v.toExponential(1);
      default: return a !== 0 && (a < 1e-3 || a >= 1e5) ? v.toExponential(2) : (+v.toPrecision(3)).toString();
    }
  }
  const dur = (s) => { if (s == null) return "—"; s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${String(m).padStart(2, "0")}m` : m >= 10 ? `${m}m` : m ? `${m}m ${String(Math.floor(s % 60)).padStart(2, "0")}s` : `${Math.round(s)}s`; };
  const stamp = (t) => (t ? new Date(t * 1000).toLocaleString("sv-SE", { hour12: false }).slice(0, 16) : "—");
  const pp = (v) => (v == null ? "—" : (100 * v).toFixed(1));
  const sgn = (v, digits = 1) => (v == null ? "" : (v >= 0 ? "+" : "−") + Math.abs(100 * v).toFixed(digits));

  // Definitions follow the code that logs each metric. Two populations in RL: the COLLECTION WINDOW = every group that
  // finished between two updates (including groups dropped for uniform reward), and the UPDATE BATCH = the
  // reward-mixed groups actually used for the gradient.
  const DESC = {
    "reward/avg@8": "收集窗口内全部完成题组的平均通过率（每题 8 次 rollout 的通过比例再取平均），含随后因奖励全同被丢弃的组。题目由自适应课程挑选，新题比例上调或已掌握的题降采样都会让它下降：它反映当前在练题目的难度，不是能力曲线，能力看 §2 held-out",
    "groups/all_fail": "收集窗口内 8 次全失败的题组占比；优势为 0，被丢弃，不进梯度", "groups/mixed": "收集窗口内有成有败的题组占比；只有这类组产生梯度", "groups/all_pass": "收集窗口内 8 次全通过的题组占比；被丢弃，不进梯度",
    "groups/finished": "两次更新之间收集完成的题组数（含被丢弃的）", "groups/mixed_count": "其中奖励有差异的题组数", "groups/trained": "本次更新实际使用的题组数（凑满固定数量才更新）",
    "optim/entropy": "本次更新的训练 token 上策略分布的平均熵；批次题目组成变化也会让它波动，持续降到 0.1 以下才算坍缩",
    "optim/policy_loss": "策略梯度替代损失（token 均值）。优势在组内零均值，损失的大小和正负不反映训练进度，只用来发现异常",
    "optim/grad_norm": "裁剪前的全局梯度范数", "optim/train_infer_logprob_gap": "训练引擎与推理引擎对同一采样 token 的 |Δ log p| 均值；过大说明离策略校正不可靠",
    "optim/is_mask_rate": "重要性权重越界、被屏蔽不参与梯度的 token 比例", "optim/policy_kl": "新旧策略间的近似 KL（仅监控，不进损失）",
    "rollout/turns_mean": "更新批次中每条轨迹的模型发言（assistant 消息）次数，均值；只含有差异组，随题目组成变化", "rollout/turns_max": "更新批次中最长轨迹的模型发言次数",
    "rollout/tokens_mean": "每条轨迹结束时的上下文 token 数（prompt + 模型输出 + 工具返回），更新批次均值",
    "rollout/tokens_mean_success": "同上，只算奖励为 1 的轨迹。含工具返回，长不等于想得多；思考量见 §2.1", "rollout/tokens_mean_failure": "同上，只算奖励为 0 的轨迹",
    "rollout/tokens_p90": "更新批次中轨迹上下文 token 的 90 分位", "rollout/response_tokens_mean": "每个训练样本 prompt 之后的 token 数（模型输出 + 工具返回）",
    "rollout/truncated_ratio": "更新批次中被标记为截断（达到长度或轮数预算）的样本比例", "rollout/repetition_frac": "回复中检测到长重复片段的样本比例",
    "rollout/infra_error_rate": "收集窗口内因沙箱 / 基础设施故障而没有奖励的会话比例；这些会话不计分、不训练", "rollout/policy_lag": "生成轨迹的策略比当前训练的策略落后的版本数（异步收集，均值）",
    "curriculum/active": "处于正常采样状态的题数", "curriculum/mastered": "历史通过率高、已降采样的题数", "curriculum/hard": "历史通过率为 0、暂时降采样的题数", "curriculum/seen": "累计至少被采样过一次的题数",
    "system/step_time": "两次参数更新之间的墙钟时间", "system/rollout_time": "为本次更新收集题组所用的时间（与上一次训练重叠）", "system/train_time": "前向 + 反向 + 参数更新的时间",
    "system/tokens_per_step": "本次更新的训练 token 数（样本平均全长 × 样本数，估算）", "system/train_tokens_per_gpu_s": "训练吞吐（每 GPU 每秒 token）", "system/train_tflops": "训练算力利用（TFLOPS / GPU）",
    "system/prefix_cache_hit": "推理端前缀缓存命中率", "system/concurrent_sandboxes": "同时运行的沙箱会话数",
    "sft/loss": "assistant token 上的交叉熵（token 均值）", "sft/grad_norm": "裁剪前的全局梯度范数", "sft/lr": "学习率",
    "sft/tokens_per_step": "每步样本全长之和（估算）", "sft/step_time": "每步墙钟时间", "sft/response_tokens_mean": "每条样本 prompt 之后的 token 数（含工具返回；损失只计 assistant token）", "sft/train_tflops": "训练算力利用",
    "eval/pass@k": "held-out：每题无偏估计 1 − C(n−c, k)/C(n, k) 再对题取平均；n 为该题有效采样数，c 为通过数",
    "eval/Δ（配对）": "held-out：同一批题上逐题通过率之差的平均（SFT 对基座，RL 对初始化），区间为按题自助法 95% CI",
    "eval/思考字符": "held-out：每个会话中模型 reasoning 文本的字符数之和", "eval/生成 token": "held-out：模型自己输出的 token（不含 prompt 与工具返回）",
    "eval/上下文 token": "held-out：会话结束时的全部上下文 token（prompt + 模型输出 + 工具返回）", "eval/同题比值": "held-out：只在参照模型和该模型都解出的题上，每题成功会话的均值之比，再取中位数；< 1 表示更短",
  };
  const DOMAINS = [["swe-py", "SWE · Python"], ["swe-multi", "SWE · 多语言"], ["term-a", "Terminal · A"], ["term-b", "Terminal · B"]];
  const dLabel = (alias) => (S.d && S.d.domain_labels && S.d.domain_labels[alias]) || (DOMAINS.find((d) => d[0] === alias) || [alias, alias])[1];
  const eLabel = (alias, dflt) => (S.d && S.d.eval_labels && S.d.eval_labels[alias]) || dflt;
  const desc = (tag) => DESC[tag] || (tag.startsWith("reward/") ? "该领域在收集窗口内的平均通过率（口径同 avg@8，受课程影响）" : tag.startsWith("mix/") ? "本次更新所用题组中该领域的占比" : tag.startsWith("groups/hist/") ? "收集窗口内 8 次中恰好通过该次数的题组占比" : "");

  // ------------------------------------------------------------------ data access
  const run = (kind) => (S.d ? S.d.runs.find((r) => r.kind === kind) : null);
  const runColor = (kind) => Charts.palette()[kind === "sft" ? 0 : 1];
  const ser = (r, tag) => (r && r.series[tag]) || [];
  const lastOf = (a) => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };
  const xOf = (r) => (S.prefs.xMode === "time" ? r.walls.map((w) => (w - (r.start || r.walls[0])) / 3600) : r.steps);
  const xFmt = () => (S.prefs.xMode === "time" ? (v) => v.toFixed(1) + "h" : (v) => String(Math.round(v)));
  const evalsOf = (runKey) => S.d.evals.filter((e) => e.run === runKey);
  const baseEval = () => S.d.evals.find((e) => e.run === "base");
  const initEval = () => {
    const k = S.d.checkpoints && S.d.checkpoints.init, hit = k && S.d.evals.find((e) => e.key === k);
    if (hit) return hit;
    const s = evalsOf("sft-v1"); return s.length ? s.reduce((b, e) => ((e.metrics["pass@1"] ?? -1) > (b.metrics["pass@1"] ?? -1) ? e : b)) : null;
  };
  const evalByKey = (k) => (S.d.evals || []).find((e) => e.key === k);
  const ciOf = (e, k, nk) => (e.metrics["ci/" + k] || (nk ? wilson(e.metrics[k], e.metrics[nk]) : [null, null]));
  const dpt = (v) => (v == null ? "—" : sgn(v) + " pt");
  const dci = (c) => (c ? `<span class="ci">[${sgn(c[0])}, ${sgn(c[1])}]</span>` : "");
  const wilson = (p, n) => { if (p == null || !n) return [null, null]; const z = 1.96, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return [Math.max(0, c - h), Math.min(1, c + h)]; };

  async function load() {
    const r = await fetch(DATA_URL + (DATA_URL.includes("?") ? "&" : "?") + "t=" + (PUBLIC ? Math.floor(Date.now() / 60000) : Date.now()), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    S.d = await r.json();
  }

  // ------------------------------------------------------------------ figures
  const draws = [];
  let figNo = 0, tabNo = 0;
  const letter = (i) => "(" + "abcdefghijklmnopqrstuvwxyz"[i] + ")";
  function panel(title, label, value, description, drawFn, onOpen) {
    const p = el("article", "panel");
    p.innerHTML = `<div class="panel-head"><div class="panel-title"><span class="pl">${label}</span>${esc(title)}</div><div class="panel-val">${value ?? ""}</div></div><div class="panel-desc">${esc(description || "")}</div><div class="chart-host"></div>`;
    const host = p.querySelector(".chart-host");
    const draw = () => { Charts.dispose(host); drawFn(host); };
    draws.push(draw); requestAnimationFrame(draw);
    if (onOpen) p.onclick = (e) => { if (!e.target.closest(".tip")) onOpen(); }; else p.style.cursor = "default";
    return p;
  }
  // spec: {title, tags:[tag]|tag, names?, refs?, yMin?}
  function metricPanel(r, spec, i) {
    if (spec.raw) r = Object.assign({}, r, { series: r.raw });
    const tags = [].concat(spec.tags), multi = tags.length > 1, k = spec.kind || kindOf(tags[0]);
    const val = multi ? "" : fmt(lastOf(ser(r, tags[0])), k);
    const mk = (host, height) => Charts.line(host, {
      series: tags.map((t, j) => ({ name: multi ? (spec.names ? spec.names[j] : t.split("/").pop()) : r.label, color: multi ? Charts.palette()[j] : runColor(r.kind), x: xOf(r), y: ser(r, t) })),
      xMode: S.prefs.xMode + (height ? "-modal" : ""), integerX: S.prefs.xMode === "step", smoothing: S.prefs.smoothing,
      log: spec.log, refs: spec.refs, yMin: spec.yMin, fmt: (v) => fmt(v, k), xFmt: xFmt(), xLabel: S.prefs.xMode === "time" ? "t" : "step", height: height || 170,
    });
    return panel(spec.title, letter(i), val, spec.desc || desc(tags[0]), (h) => mk(h), () => openModal(spec.title, spec.desc || desc(tags[0]), tags.flatMap((t) => ser(r, t)), k, (h) => mk(h, 420)));
  }
  function figure(parent, panels, caption, cls) {
    figNo++;
    const g = el("div", "figgrid" + (cls ? " " + cls : "")); panels.forEach((p) => g.appendChild(p));
    parent.appendChild(g); parent.appendChild(el("p", "caption", `<b>Figure ${figNo}.</b>${caption}`));
  }
  function controls() {
    const c = el("div", "controls");
    c.innerHTML = `<span>x 轴<span class="seg" data-k="xMode"><button data-v="step">update</button><button data-v="time">wall-clock</button></span></span>
      <span>平滑 (EMA) <input type="range" min="0" max="0.95" step="0.05" value="${S.prefs.smoothing}"> <span class="mono" data-f>${S.prefs.smoothing.toFixed(2)}</span></span>`;
    c.querySelectorAll(".seg button").forEach((b) => { if (S.prefs.xMode === b.dataset.v) b.classList.add("on"); b.onclick = () => { S.prefs.xMode = b.dataset.v; save(); render(); }; });
    const rg = c.querySelector("input"); rg.oninput = () => { S.prefs.smoothing = +rg.value; c.querySelector("[data-f]").textContent = (+rg.value).toFixed(2); save(); draws.forEach((d) => d()); };
    return c;
  }

  // ------------------------------------------------------------------ report sections
  function titleBlock(root) {
    const rl = run("rl"), live = S.d.runs.some((r) => r.mode === "live");
    const t = el("div", "titleblock");
    t.innerHTML = `<h1>Qwen3.5-4B 智能体后训练：教师蒸馏 SFT 与长程强化学习</h1>
      <div class="byline"><span><b>DreaMax</b> · Live training report</span><span>模型 Qwen3.5-4B（dense）· 软件工程与终端任务</span>
      <span><span class="dot ${live ? "live" : ""}"></span>${live ? `RL 进行中 · update ${rl?.step.last ?? "—"}` : "idle"}</span><span>数据更新于 ${stamp(S.d.exported_at)}</span></div>`;
    root.appendChild(t);
    if (S.d.private) for (const n of (S.d.notices || []).slice(0, 6))
      root.appendChild(el("div", "notice", `<span class="ic ${n.level === "crit" ? "crit" : "warn"}" aria-hidden="true">!</span><span class="mono small muted">${stamp(n.t)}</span> <b>${esc(n.run || "")}</b> ${esc(n.text)}`));
  }
  function abstract(root) {
    const b = baseEval(), i = initEval(), rl = run("rl"), sft = run("sft");
    const rlE = evalsOf("rl-v1"), lastRl = rlE[rlE.length - 1];
    const best = [b, i, ...rlE].filter(Boolean).reduce((x, e) => ((e.metrics["pass@1"] ?? -1) > (x.metrics["pass@1"] ?? -1) ? e : x), b || i);
    const tokens = (sft?.totals.tokens_cum || 0) + (rl?.totals.tokens_cum || 0);
    const a = el("div", "abstract");
    const txt = `我们在真实的容器化软件工程与终端任务上对 4B 参数模型进行两阶段后训练。第一阶段用更强教师模型在同一智能体框架下产生的、经测试验证通过的轨迹做蒸馏 SFT：
      held-out 开发集的 pass@1 从基座的 <b>${pp(b?.metrics["pass@1"])}%</b> 提升到 <b>${pp(i?.metrics["pass@1"])}%</b>（SFT step ${i?.step ?? "—"}），pass@4 从 ${pp(b?.metrics["pass@4"])}% 到 ${pp(i?.metrics["pass@4"])}%。
      第二阶段从该检查点出发，以可执行测试作为唯一奖励进行组相对策略梯度 RL（长上下文、上百轮交互）。目前 RL 已完成 <b>${rl?.step.last ?? 0}</b> 次参数更新；
      ${lastRl ? `最近一次 held-out 评测（update ${lastRl.step}）pass@1 为 <b>${pp(lastRl.metrics["pass@1"])}%</b>，与 SFT 初始化在同一批题上的配对差为 ${dpt(lastRl.metrics.paired?.d1 ?? (lastRl.metrics["pass@1"] - (i?.metrics["pass@1"] ?? 0)))}${lastRl.metrics.paired?.["ci/d1"] ? `（95% CI ${sgn(lastRl.metrics.paired["ci/d1"][0])} ~ ${sgn(lastRl.metrics.paired["ci/d1"][1])}）` : ""}。` : "首次 held-out 评测在第 10 次更新后进行。"}
      本页数据直接来自训练日志，自动更新。`;
    const d1 = best && b ? best.metrics["pass@1"] - b.metrics["pass@1"] : null;
    a.innerHTML = `<div><div class="label">Abstract</div><p>${txt}</p></div>
      <div class="tiles">
        <div class="tile"><div class="k">Held-out pass@1 · 最佳</div><div class="v num">${pp(best?.metrics["pass@1"])}%</div><div class="d"><span class="${d1 >= 0 ? "up" : "down"}">${d1 >= 0 ? "▲" : "▼"} ${sgn(d1)} pt</span> vs 基座 · ${esc(best?.model || "")}</div></div>
        <div class="tile"><div class="k">Held-out pass@2 · 同一模型</div><div class="v num">${pp(best?.metrics["pass@2"])}%</div><div class="d">基座 ${pp(b?.metrics["pass@2"])}% · 各行可比</div></div>
        <div class="tile"><div class="k">RL 参数更新</div><div class="v num">${rl?.step.last ?? 0}</div><div class="d">已运行 ${dur(rl?.start ? (rl.end || Date.now() / 1000) - rl.start : null)}</div></div>
        <div class="tile"><div class="k">累计训练 token</div><div class="v num">${fmt(tokens, "compact")}</div><div class="d">SFT ${fmt(sft?.totals.tokens_cum, "compact")} · RL ${fmt(rl?.totals.tokens_cum, "compact")}</div></div>
      </div>`;
    root.appendChild(a);
  }
  function sec(root, no, title, lede) { const s = el("section", "sec"); s.innerHTML = `<h2><span class="no">${no}</span>${title}</h2>${lede ? `<p class="lede">${lede}</p>` : ""}`; root.appendChild(s); return s; }
  function sub(parent, no, title) { parent.appendChild(el("h3", "sub", `<span class="no">${no}</span>${title}`)); }

  function runsSection(root) {
    const s = sec(root, "1", "训练运行", "只列正式运行；冒烟测试、数据准备与对照实验不在此页。");
    const box = el("div", "runs");
    for (const r of [run("sft"), run("rl")].filter(Boolean)) {
      const live = r.mode === "live", st = r.step, frac = st.expected ? Math.min(1, (st.since || 0) / st.expected) : null;
      const row = el("div", "run");
      row.innerHTML = `<div><div class="name"><i class="sw" style="background:${runColor(r.kind)}"></i>${esc(r.label)}</div><div class="state"><span class="dot ${live ? "live" : ""}"></span>${live ? "进行中" : "已完成"}</div></div>
        <div class="stepn num">${st.last ?? "—"}<small>${r.kind === "rl" ? "updates" : "steps"}</small></div>
        <div class="meta">开始 <b>${stamp(r.start)}</b> · 用时 <b>${dur(r.start ? (r.end || (live ? Date.now() / 1000 : st.last_wall)) - r.start : null)}</b><br>
          token <b>${fmt(r.totals.tokens_cum, "compact")}</b> · 轨迹 <b>${fmt(r.totals.trained_cum, "int")}</b>${r.kind === "rl" ? ` · 沙箱会话 <b>${fmt(r.totals.sandboxes_cum, "int")}</b>` : ""}</div>
        <div class="meta">${live && frac != null ? `当前 update 已 ${dur(st.since)} / 典型 ${dur(st.expected)}<div class="track"><span style="width:${(100 * frac).toFixed(1)}%"></span></div>${st.target ? `本批已收集 ${st.accepted ?? 0} / ${st.target} 个有效题组` : ""}` : r.kind === "sft" ? `RL 初始化选用 step ${initEval()?.step ?? "—"}（见表 1）` : ""}</div>`;
      box.appendChild(row);
    }
    s.appendChild(box);
    const rl = run("rl"); if (!rl) return;
    sub(s, "1.1", "稳定性检查（最近一次更新）");
    const L = (t) => lastOf(ser(rl, t)), e0 = ser(rl, "optim/entropy").find((v) => v != null);
    const rows = [
      ["策略熵", L("optim/entropy"), (v) => (v < 0.1 ? "crit" : e0 && v < 0.5 * e0 ? "warn" : "ok"), "≥ 0.1，且不低于初值一半", "num"],
      ["训推 log-prob 差", L("optim/train_infer_logprob_gap"), (v) => (v > 0.05 ? "crit" : v > 0.02 ? "warn" : "ok"), "≤ 0.02", "num"],
      ["重要性权重屏蔽率", L("optim/is_mask_rate"), (v) => (v > 1e-2 ? "crit" : v > 1e-3 ? "warn" : "ok"), "≤ 0.1%", "pct"],
      ["梯度范数", L("optim/grad_norm"), (v) => (!isFinite(v) || v === 0 ? "crit" : "ok"), "有限且非零", "num"],
      ["基础设施失败率", L("rollout/infra_error_rate"), (v) => (v > 0.25 ? "crit" : v > 0.1 ? "warn" : "ok"), "≤ 10%（不计入奖励）", "pct"],
      ["截断率", L("rollout/truncated_ratio"), (v) => (v > 0.2 ? "warn" : "ok"), "≤ 20%", "pct"],
    ];
    const rlE = evalsOf("rl-v1"), init = initEval();
    if (rlE.length && init) rows.push(["held-out pass@1 vs 初始化", rlE[rlE.length - 1].metrics["pass@1"], (v) => (v >= init.metrics["pass@1"] ? "ok" : "warn"), `≥ ${pp(init.metrics["pass@1"])}%`, "pct"]);
    const icon = { ok: "✓", warn: "!", crit: "✕", na: "–" }, word = { ok: "正常", warn: "关注", crit: "越线", na: "暂无" };
    const g = el("div", "checks");
    g.innerHTML = rows.map(([name, v, f, rule, k]) => { const c = v == null ? "na" : f(v); return `<div class="check"><span class="ic ${c}" aria-hidden="true">${icon[c]}</span><span><b>${name}</b><span class="rule">${word[c]} · ${rule}</span></span><span class="cv">${fmt(v, k)}</span></div>`; }).join("");
    s.appendChild(g);
  }

  function evalSection(root) {
    const s = sec(root, "2", "Held-out 评测" + (S.d.eval_set ? ` <span class="muted">· ${esc(S.d.eval_set)}</span>` : ""), "开发集中的题目不参与任何训练（温度 1.0）。基座与 SFT 验收每题采样 4 次；RL 期间为节省时间每题采样 2 次。pass@k 按题用无偏估计计算后取平均，因此各行的 pass@1 与 pass@2 可以直接比较，pass@4 只有 4 次采样的行才有。最终测试集只在全部训练结束后评测一次，不在此页展示。<a href=\"#checkpoints\">全部检查点 →</a>");
    const b = baseEval(), init = initEval(), rows = S.d.evals;
    const cols = [["pass@1", "pass@1"], ["pass@2", "pass@2"], ["pass@4", "pass@4"], ["pass@1/swe", "SWE"], ["pass@1/term-a", "Term-A"], ["pass@1/term-b", "Term-B"]];
    const best = Object.fromEntries(cols.map(([k]) => [k, Math.max(...rows.map((e) => e.metrics[k] ?? -1))]));
    const stage = (e) => (e.run === "base" ? "—" : e.run === "sft-v1" ? "SFT" : "RL");
    tabNo++;
    const tw = el("div", "table-wrap");
    const body = (list) => list.map((e) => {
      const [lo, hi] = ciOf(e, "pass@1", "n"), pr = e.metrics.paired;
      return `<tr class="${e === init ? "sel" : ""}"><td>${esc(e.run === "rl-v1" ? `RL update ${e.step}` : e.model === "base" ? "Qwen3.5-4B 基座" : e.model)}</td><td>${stage(e)}</td><td>×${e.metrics.k ?? "—"}</td>
        ${cols.map(([k], j) => `<td class="${e.metrics[k] === best[k] && rows.length > 1 ? "best" : ""}">${pp(e.metrics[k])}${j === 0 && lo != null ? `<span class="ci">[${pp(lo)}, ${pp(hi)}]</span>` : ""}</td>`).join("")}
        <td>${pr ? dpt(pr.d1) + dci(pr["ci/d1"]) : "—"}</td><td>${pr ? `<span class="up">${pr.up}↑</span> <span class="down">${pr.down}↓</span>` : "—"}</td>
        <td>${e.metrics.entropy == null ? "—" : e.metrics.entropy.toFixed(3)}</td><td>${e.metrics.n ?? "—"}</td></tr>`;
    }).join("");
    const nc = 13;
    tw.innerHTML = `<table class="paper"><thead><tr><th>模型</th><th>阶段</th><th>采样/题</th><th>pass@1 [95% CI]</th><th>pass@2</th><th>pass@4</th><th>${eLabel("swe", "SWE")}</th><th>${eLabel("term-a", "Term-A")}</th><th>${eLabel("term-b", "Term-B")}</th><th>Δ pass@1（配对）</th><th>题数 ↑/↓</th><th>熵</th><th>有效会话</th></tr></thead><tbody>
      ${body(rows.filter((e) => e.run !== "rl-v1"))}
      ${evalsOf("rl-v1").length ? `<tr class="grp"><td colspan="${nc}">RL v1（从 ● 行初始化；Δ 相对 ● 行）</td></tr>${body(evalsOf("rl-v1"))}` : `<tr class="grp"><td colspan="${nc}">RL v1：首次评测在第 10 次更新后</td></tr>`}
      </tbody></table>`;
    s.appendChild(tw);
    s.appendChild(el("p", "caption", `<b>Table ${tabNo}.</b>开发集结果（%）。pass@k 为每题无偏估计 1 − C(n−c, k)/C(n, k) 的平均（n 为该题有效采样数，c 为通过数）；领域列为该领域的 pass@1；“—”表示采样数不足以估计。pass@1 的区间是按题自助法（bootstrap）的 95% CI。Δ 为与参照模型在同一批题上的逐题配对差（SFT 行对基座，RL 行对 ● 初始化），括号内为其 95% CI，区间跨过 0 即与参照没有可分辨的差异；“题数 ↑/↓”为逐题通过率上升 / 下降的题数。每列最优值加粗；● 标记被选作 RL 初始化的检查点（pass@1 上升、pass@4 不降且熵未坍缩）。`));

    // Figure: held-out metrics along RL, starting from the init checkpoint (update 0)
    const rlE = evalsOf("rl-v1");
    const pts = init ? [{ step: 0, metrics: init.metrics }, ...rlE] : rlE;
    const specs = [["pass@1", "pass@1 · 全部", "pass@1", "pct"], ["pass@1/swe", "pass@1 · " + eLabel("swe", "SWE"), "pass@1/swe", "pct"], ["pass@1/term-a", "pass@1 · " + eLabel("term-a", "Term-A"), "pass@1/term-a", "pct"],
      ["pass@1/term-b", "pass@1 · " + eLabel("term-b", "Term-B"), "pass@1/term-b", "pct"], ["pass@2", "pass@2 · 全部", "pass@2", "pct"], ["entropy", "采样熵", "entropy", "num"]];
    const panels = specs.map(([k, title, , kind], i) => {
      const nk = k === "pass@1" ? "n" : k.startsWith("pass@1/") ? "n/" + k.split("/")[1] : null;
      const ci = pts.map((e) => ciOf(e, k, nk));
      const refs = b && b.metrics[k] != null ? [{ y: b.metrics[k], label: `基座 ${kind === "pct" ? pp(b.metrics[k]) + "%" : b.metrics[k].toFixed(3)}` }] : [];
      const mk = (host, height) => Charts.line(host, { series: [{ name: "RL v1", color: runColor("rl"), x: pts.map((e) => e.step), y: pts.map((e) => e.metrics[k] ?? null), lo: ci.map((c) => c[0]), hi: ci.map((c) => c[1]) }],
        xMode: "eval" + (height ? "-modal" : ""), integerX: true, refs, xMin: -0.4, xMax: Math.max(10, ...pts.map((e) => e.step)), fmt: (v) => fmt(v, kind), xFmt: (v) => String(Math.round(v)), xLabel: "update", height: height || 170, sparseNote: false });
      const last = pts[pts.length - 1];
      return panel(title, letter(i), last ? fmt(last.metrics[k], kind) : "", i === 0 ? "update 0 = SFT 初始化；竖线为 95% 区间" : "", (h) => mk(h), () => openModal(title, "held-out 开发集 · 沿 RL 更新", pts.map((e) => e.metrics[k]), kind, (h) => mk(h, 420)));
    });
    figure(s, panels, `沿 RL 更新的 held-out 指标。update 0 为 SFT 初始化检查点，虚线为基座模型。每 10 次更新评测一次${rlE.length ? "" : "，当前只有初始化点"}。全部与领域 pass@1、pass@2 的竖线为按题自助法 95% CI（领域列为 Wilson 近似）；单次评测约 110 个会话，±9 pt 以内的波动不可分辨，看趋势需要多个评测点。`);
    behaviourSection(s);
  }

  // Same held-out tasks: how each model works (turns, thinking, generated tokens), not only whether it passes.
  function behaviourSection(s) {
    const rows = S.d.evals.filter((e) => e.metrics.behaviour);
    if (!rows.length) return;
    sub(s, "2.1", "同题行为对比：思考量与交互轮数");
    s.appendChild(el("p", "lede", "同一批 held-out 题上，每个模型<b>怎么</b>做题。“思考字符”是模型 reasoning 文本的长度，“生成 token”是模型自己输出的 token（不含 prompt 和工具返回），“上下文 token”是会话结束时的全部上下文。成功会话的长度还取决于“解出了哪些题”，所以右侧的<b>同题比值</b>只在参照模型和该模型都解出的题上计算：每题先对成功会话取平均，再取各题比值的中位数，&lt; 1 表示比参照更短。训练曲线 §3.3 的长度统计受批次题目组成影响，看思考量是否下降应以本表为准。"));
    const init = initEval(), stage = (e) => (e.run === "base" ? "—" : e.run === "sft-v1" ? "SFT" : "RL");
    const n0 = (v) => (v == null ? "—" : fmt(v, "compact")), r2 = (v) => (v == null ? "—" : "×" + v.toFixed(2));
    const one = (B, f, k) => `${k(B[f + "/all"])}<span class="ci">${k(B[f + "/ok"])} / ${k(B[f + "/fail"])}</span>`;
    const ratio = (M, f) => (M && M[f + "/ratio"] != null ? `${r2(M[f + "/ratio"])}<span class="ci">${M[f + "/shorter"]}/${M.tasks} 题更短</span>` : "—");
    const body = (list) => list.map((e) => {
      const B = e.metrics.behaviour, M = B.matched;
      return `<tr class="${e === init ? "sel" : ""}"><td>${esc(e.run === "rl-v1" ? `RL update ${e.step}` : e.model === "base" ? "Qwen3.5-4B 基座" : e.model)}</td><td>${stage(e)}</td><td>${B.sessions}<span class="ci">成功 ${B["n/ok"]}</span></td>
        <td>${one(B, "turns", (v) => (v == null ? "—" : String(Math.round(v))))}</td><td>${one(B, "think", n0)}</td><td>${one(B, "think_turn", n0)}</td><td>${one(B, "gen", n0)}</td><td>${one(B, "ctx", n0)}</td>
        <td>${B["fail/turn_cap"] == null ? "—" : pp(B["fail/turn_cap"]) + "%"}</td><td>${ratio(M, "turns")}</td><td>${ratio(M, "think")}</td><td>${ratio(M, "think_turn")}</td><td>${ratio(M, "gen")}</td></tr>`;
    }).join("");
    tabNo++;
    const tw = el("div", "table-wrap"), nc = 13;
    const rlRows = rows.filter((e) => e.run === "rl-v1");
    tw.innerHTML = `<table class="paper"><thead><tr><th rowspan="2">模型</th><th rowspan="2">阶段</th><th rowspan="2">会话</th><th colspan="5">中位数（全部；小字为 成功 / 失败）</th><th rowspan="2">失败中轮数触顶</th><th colspan="4">同题比值（双方都解出的题）</th></tr>
      <tr><th>模型轮数</th><th>思考字符</th><th>思考字符 / 轮</th><th>生成 token</th><th>上下文 token</th><th>轮数</th><th>思考字符</th><th>思考 / 轮</th><th>生成 token</th></tr></thead><tbody>
      ${body(rows.filter((e) => e.run !== "rl-v1"))}${rlRows.length ? `<tr class="grp"><td colspan="${nc}">RL v1（同题比值相对 ● 初始化）</td></tr>${body(rlRows)}` : ""}</tbody></table>`;
    s.appendChild(tw);
    s.appendChild(el("p", "caption", `<b>Table ${tabNo}.</b>held-out 开发集上的行为统计（所有数为每会话的中位数）。“模型轮数”为模型发言次数；“思考字符 / 轮”为单次发言的思考长度。“失败中轮数触顶”为失败会话中交互轮数接近上限的比例，衡量“没做完”而不是“做错了”。同题比值：SFT 行相对基座，RL 行相对 ● 初始化；小字为比参照更短的题数 / 可比题数。可比题只有几十道，比值在 ×0.9–×1.1 之间的变化不可分辨。`));
    // Figure: along RL, update 0 = init
    const pts = (init && init.metrics.behaviour ? [{ step: 0, metrics: init.metrics }] : []).concat(rlRows);
    if (pts.length < 2) return;
    const xs = pts.map((e) => e.step), B = (e) => e.metrics.behaviour;
    const line = (title, i, d, series, kind, refs) => {
      const mk = (host, height) => Charts.line(host, { series, refs, xMode: "beh" + (height ? "-modal" : ""), integerX: true, xMin: -0.4, xMax: Math.max(10, ...xs), fmt: (v) => (kind === "ratio" ? "×" + v.toFixed(2) : fmt(v, kind)), xFmt: (v) => String(Math.round(v)), xLabel: "update", height: height || 170, sparseNote: false });
      return panel(title, letter(i), "", d, (h) => mk(h), () => openModal(title, d, series.flatMap((x) => x.y), kind === "ratio" ? "num" : kind, (h) => mk(h, 420)));
    };
    const okf = (f) => [{ name: "成功", color: css("--good"), x: xs, y: pts.map((e) => B(e)[f + "/ok"] ?? null) }, { name: "失败", color: css("--crit"), x: xs, y: pts.map((e) => B(e)[f + "/fail"] ?? null) }];
    const pal = Charts.palette();
    const mt = (f, j, name) => ({ name, color: pal[j], x: [0, ...rlRows.map((e) => e.step)], y: [1, ...rlRows.map((e) => (B(e).matched || {})[f + "/ratio"] ?? null)] });
    figure(s, [
      line("模型轮数（中位）", 0, "update 0 = SFT 初始化", okf("turns"), "num"),
      line("思考字符 / 轮（中位）", 1, "单次发言的思考长度", okf("think_turn"), "compact"),
      line("生成 token / 会话（中位）", 2, "模型自己输出的 token", okf("gen"), "compact"),
      line("同题比值 vs 初始化", 3, "双方都解出的题；< 1 为更短", [mt("turns", 0, "轮数"), mt("think", 1, "思考字符"), mt("think_turn", 2, "思考 / 轮"), mt("gen", 3, "生成 token")], "ratio", [{ y: 1, label: "= 初始化" }]),
    ], "沿 RL 更新的 held-out 行为。(a–c) 成功与失败会话分开的中位数；(d) 同题比值，虚线 ×1 为与初始化相同。思考是否变少看 (b)(d)：比值低于 1 且持续下降才说明在压缩思考；轮数下降而单轮思考不降，说明省掉的是重复的试探步骤。");
  }

  function rlSection(root) {
    const rl = run("rl"); if (!rl) return;
    const s = sec(root, "3", "RL 训练动态", "以下统计来自训练题上的 rollout（每题一组 8 次采样），与 held-out 评测相互独立。注意两种口径：<b>收集窗口</b> = 两次更新之间完成的全部题组（含随后被丢弃的），<b>更新批次</b> = 实际进入本次梯度的有差异题组。两者的题目都由自适应课程挑选，曲线的升降首先反映“在练哪些题”，模型能力的变化只看 §2。");
    s.appendChild(controls());
    const D = DOMAINS.map((d) => dLabel(d[0]));
    sub(s, "3.1", "奖励与难度分布");
    const hist = Array.from({ length: 9 }, (_, i) => lastOf(ser(rl, `groups/hist/${i}`)));
    const histPanel = panel(`通过数分布（收集窗口）· update ${rl.step.last ?? "—"}`, letter(3), "", "题组按“8 次中通过几次”的占比；两端（0/8、8/8）被丢弃，不产生梯度",
      (h) => Charts.bars(h, { labels: hist.map((_, i) => `${i}/8`), values: hist, color: runColor("rl"), fmt: (v) => fmt(v, "pct"), height: 170 }));
    figure(s, [
      metricPanel(rl, { title: "训练题采样通过率 avg@8", tags: "reward/avg@8", yMin: 0, desc: "收集窗口内全部题组；随课程挑题变化，不是能力曲线" }, 0),
      metricPanel(rl, { title: "各领域训练题采样通过率", tags: DOMAINS.map((d) => "reward/" + d[0]), names: D, yMin: 0, desc: "口径同 (a)，按领域；题少的领域单步波动大" }, 1),
      metricPanel(rl, { title: "收集到的题组：结果构成", tags: ["groups/all_fail", "groups/mixed", "groups/all_pass"], names: ["全失败", "有差异", "全通过"], yMin: 0, desc: "收集窗口内占比；只有“有差异”的题组产生梯度" }, 2),
      histPanel,
      metricPanel(rl, { title: "题组数", tags: ["groups/finished", "groups/mixed_count", "groups/trained"], names: ["收集完成", "其中有差异", "用于本次更新"], kind: "int", yMin: 0, desc: "完成数与有差异数的比值即“有效率”，决定凑满一次更新要收集多久" }, 4),
      metricPanel(rl, { title: "更新批次的领域构成", tags: DOMAINS.map((d) => "mix/" + d[0]), names: D, yMin: 0, desc: "本次更新所用题组中各领域的占比" }, 5),
    ], "奖励与难度。(a–d) 统计收集窗口内的全部题组。课程会上调新题比例、对已掌握的题降采样，这两者都会让 (a)(b) 下降，所以它们说明“当前在练的题有多难”，不能当作能力或泛化指标。(c–e) 组内奖励全同的题组优势为 0 而被丢弃；每次更新凑满固定数量的有差异题组，有差异的比例越低，凑满一次更新需要的时间越长。");
    sub(s, "3.2", "优化稳定性");
    figure(s, [
      metricPanel(rl, { title: "策略熵（更新批次 token）", tags: "optim/entropy", refs: [{ y: 0.1, label: "坍缩线 0.1" }] }, 0),
      metricPanel(rl, { title: "训推 log-prob 差", tags: "optim/train_infer_logprob_gap", refs: [{ y: 0.02, label: "红线 0.02" }], yMin: 0 }, 1),
      metricPanel(rl, { title: "重要性权重屏蔽率", tags: "optim/is_mask_rate", refs: [{ y: 1e-3, label: "0.1%" }], yMin: 0 }, 2),
      metricPanel(rl, { title: "梯度范数（裁剪前）", tags: "optim/grad_norm", yMin: 0 }, 3),
      metricPanel(rl, { title: "策略损失（不是进度信号）", tags: "optim/policy_loss" }, 4),
    ], "优化稳定性。训练与推理使用不同引擎，二者对同一 token 的概率差（b）过大时离策略校正会失效；越界的重要性权重被屏蔽（c）。熵（a）持续快速下降是模式坍缩的先兆，单步的起伏多半来自批次题目组成。(e) 优势在组内零均值，损失数值不随训练单调变化，只用于发现异常。虚线为监控阈值，越线会自动告警并暂停。");
    sub(s, "3.3", "Rollout 行为");
    figure(s, [
      metricPanel(rl, { title: "模型轮数（更新批次）", tags: ["rollout/turns_mean", "rollout/turns_max"], names: ["平均", "最长一条"], kind: "num", yMin: 0, desc: "每条轨迹的模型发言次数" }, 0),
      metricPanel(rl, { title: "上下文长度：成功 vs 失败", tags: ["rollout/tokens_mean_success", "rollout/tokens_mean_failure"], names: ["成功", "失败"], yMin: 0, desc: "更新批次；含 prompt 与工具返回，长 ≠ 想得多（见 §2.1）" }, 1),
      metricPanel(rl, { title: "截断比例（更新批次）", tags: "rollout/truncated_ratio", yMin: 0, desc: "达到长度或轮数预算的样本比例" }, 2),
      metricPanel(rl, { title: "基础设施失败率（收集窗口）", tags: "rollout/infra_error_rate", refs: [{ y: 0.1, label: "10%" }], yMin: 0 }, 3),
      metricPanel(rl, { title: "策略滞后（版本数）", tags: "rollout/policy_lag", kind: "num", yMin: 0 }, 4),
      metricPanel(rl, { title: "重复退化比例", tags: "rollout/repetition_frac", yMin: 0 }, 5),
    ], "Rollout 行为。(a–c, f) 只统计进入本次更新的有差异题组，随批次里是哪些题而大幅波动，不宜解读为“模型变长 / 变短”；同一批题上的前后对比见 §2.1。(d) 基础设施失败（沙箱或网络故障）的会话不计入奖励，也不参与训练；由模型自身动作造成的环境损坏按失败计。(e) 异步收集导致的策略滞后有上限。");
    sub(s, "3.4", "课程与系统");
    figure(s, [
      metricPanel(rl, { title: "课程状态（题数）", tags: ["curriculum/active", "curriculum/mastered", "curriculum/hard"], names: ["正常采样", "已掌握", "过难"], kind: "int", yMin: 0, desc: "按每题的历史通过率在三种状态间迁移；后两种降采样" }, 0),
      metricPanel(rl, { title: "单步耗时", tags: ["system/step_time", "system/rollout_time", "system/train_time"], names: ["两次更新间隔", "收集", "训练"], kind: "dur", yMin: 0, desc: "收集与上一次训练重叠，二者之和可大于间隔" }, 1),
      metricPanel(rl, { title: "每次更新的训练 token（估算）", tags: "system/tokens_per_step", yMin: 0 }, 2),
      metricPanel(rl, { title: "训练吞吐（token / GPU / s）", tags: "system/train_tokens_per_gpu_s", kind: "compact", yMin: 0 }, 3),
      metricPanel(rl, { title: "训练算力利用", tags: "system/train_tflops", kind: "num", yMin: 0, desc: "TFLOPS / GPU（训练阶段）" }, 4),
      metricPanel(rl, { title: "累计采样过的题", tags: "curriculum/seen", kind: "int", yMin: 0 }, 5),
    ], "课程与系统。(a, f) 自适应课程按每题的历史通过率调整采样，并持续引入未见过的题；(b–e) 一次更新的大部分时间花在长程 rollout 上，间隔主要由“凑满有差异题组要多久”决定。");
  }

  function samplerLive(root) {                                        // in-step progress + event feed (public copy has task names removed)
    const rl = run("rl"); if (!rl || !rl.live) return;
    const lv = rl.live, p = lv.progress || {}, dom = p.by_domain || {};
    const s = sec(root, "3.5", "采样器实况" + (S.d.private ? ' <span class="muted">· 仅本地（含题目 ID）</span>' : ""), `当前收集 update ${p.collecting_rollout ?? "—"}：已接受 ${p.accepted_groups ?? 0} / ${p.target_groups ?? "—"} 个有效题组${lv.log_time ? ` · 日志 ${stamp(lv.log_time)}` : ""}。`);
    const names = Object.keys(dom);
    const maxF = Math.max(1, ...names.map((d) => dom[d].finished || 0));
    const g = el("div", "figgrid two");
    g.innerHTML = `<article class="panel" style="cursor:default"><div class="panel-head"><div class="panel-title">本步各领域题组</div></div><div class="table-wrap">${names.length ? `<table class="paper"><thead><tr><th>领域</th><th>完成</th><th>有差异</th><th>全 0</th><th>全 1</th><th>infra 会话</th></tr></thead><tbody>${names.map((d) => { const x = dom[d]; return `<tr><td>${esc(dLabel(d))}</td><td>${x.finished ?? 0}<span class="bar" style="width:${(50 * (x.finished || 0)) / maxF}px"></span></td><td>${x.measurable ?? 0}</td><td>${x.zero ?? 0}</td><td>${x.one ?? 0}</td><td>${x.infra_sessions ?? 0}</td></tr>`; }).join("")}</tbody></table>` : '<div class="nodata" style="height:120px">等待本步第一批题组</div>'}</div></article>
      <article class="panel" style="cursor:default"><div class="panel-head"><div class="panel-title">事件流</div><div class="panel-val muted">${(lv.feed || []).length}</div></div><div class="feed">${(lv.feed || []).map((f) => `<div><span class="t">${stamp(f.t).slice(5)}</span><span class="${esc(f.kind)}">${esc(f.text)}</span></div>`).join("") || '<div class="muted">暂无事件</div>'}</div></article>`;
    s.appendChild(g);
  }

  function sftSection(root) {
    const sft = run("sft"); if (!sft) return;
    const s = sec(root, "4", "SFT 训练曲线", "教师轨迹蒸馏；只在 assistant token 上计算损失。");
    figure(s, [
      metricPanel(sft, { title: "训练损失", tags: "sft/loss" }, 0),
      metricPanel(sft, { title: "梯度范数", tags: "sft/grad_norm", yMin: 0 }, 1),
      sft.series["sft/lr"] ? metricPanel(sft, { title: "学习率", tags: "sft/lr", yMin: 0 }, 2) : metricPanel(sft, { title: "训练算力利用（TFLOPS / GPU）", tags: "sft/train_tflops", kind: "num", yMin: 0 }, 2),
      metricPanel(sft, { title: "每步 token（样本全长）", tags: "sft/tokens_per_step", yMin: 0 }, 3),
      metricPanel(sft, { title: "每条样本 prompt 之后的 token", tags: "sft/response_tokens_mean", yMin: 0 }, 4),
      metricPanel(sft, { title: "单步耗时", tags: "sft/step_time", yMin: 0 }, 5),
    ], "SFT 训练曲线。轨迹长度差异很大，每步 token 数（d）随批次波动；训练损失的阶梯形下降对应 epoch 边界。验收看的是表 1 的 held-out 指标，而不是训练损失。");
  }

  function renderReport(root) {
    figNo = 0; tabNo = 0;
    titleBlock(root); abstract(root); runsSection(root); evalSection(root); rlSection(root); samplerLive(root); sftSection(root);
  }

  // ------------------------------------------------------------------ checkpoints
  const ROLE = { rl_init: ["RL 初始化", "r-init"], best: ["held-out 最佳", "r-best"], latest: ["最新", "r-latest"],
    gate_pass: ["闸门通过", "r-pass"], gate_fail: ["闸门未通过", "r-fail"], reference: ["参照", "r-ref"] };
  const STAGE = { base: "基座", sft: "SFT", rl: "RL" };
  const ckName = (i) => (i.stage === "base" ? "Qwen3.5-4B 基座" : `${STAGE[i.stage]} ${i.stage === "rl" ? "update" : "step"} ${i.step}`);
  const ckShort = (i) => (i.stage === "base" ? "基座" : `${i.stage === "rl" ? "R" : "S"}${i.step}`);
  const gb = (a) => (a && a.gb != null ? a.gb.toFixed(1) + " GB" : "—");
  function renderCheckpoints(root) {
    figNo = 0; tabNo = 0;
    const ck = S.d.checkpoints;
    root.appendChild(el("div", "titleblock", `<h1>Checkpoints</h1><div class="byline"><span>所有保存的模型检查点：保存时间、训练进度、产物与 held-out 结果</span><span>数据更新于 ${stamp(S.d.exported_at)}</span></div>`));
    if (!ck || !ck.items) { root.appendChild(el("div", "empty", "暂无检查点数据")); return; }
    const items = ck.items, ev = (i) => (i.eval_key ? evalByKey(i.eval_key) : null);
    const evald = items.filter((i) => ev(i)), init = items.find((i) => i.roles.includes("rl_init"));
    const best = items.find((i) => i.roles.includes("best")), latest = items.find((i) => i.roles.includes("latest"));
    const resum = [...items].reverse().find((i) => i.stage === "rl" && i.artifacts.megatron);
    const disk = items.reduce((a, i) => a + Object.values(i.artifacts || {}).reduce((b, x) => b + (x && x.gb ? x.gb : 0), 0), 0);
    const bm = best && ev(best), bpr = bm && bm.metrics.paired;
    const t = el("div", "abstract ck-head");
    t.innerHTML = `<div><div class="label">Summary</div><p>SFT 每个保存点都同时保留 HF 导出（可直接评测、部署）与 Megatron 检查点（含优化器状态，可续训）。RL 每 10 次更新保存一次并在开发集上评测；Megatron 检查点每个约 ${gb(resum?.artifacts.megatron).replace(" GB", "")} GB，只保留最新 ${ck.retention?.rl ?? 2} 个，更早的只留 HF 导出，可评测但不能续训。RL 续训时同时恢复课程状态。<br><br>
      模型之间的比较一律用同一批题上的<b>逐题配对差</b>：SFT 检查点对基座，RL 检查点对 RL 初始化（${init ? esc(ckName(init)) : "—"}）。单次评测约 110–220 个会话，配对差的 95% 区间约 ±9–10 pt；区间跨过 0 表示与参照还不可分辨。</p></div>
      <div class="tiles">
        <div class="tile"><div class="k">检查点</div><div class="v num">${items.length - 1}</div><div class="d">其中 ${evald.length - 1} 个已评测 · 另有基座参照</div></div>
        <div class="tile"><div class="k">held-out 最佳 · pass@1</div><div class="v num">${pp(bm?.metrics["pass@1"])}%</div><div class="d">${best ? esc(ckName(best)) : "—"}${bpr ? ` · 配对 ${dpt(bpr.d1)}` : ""}</div></div>
        <div class="tile"><div class="k">最新可续训</div><div class="v num">${resum ? ckShort(resum) : "—"}</div><div class="d">${resum ? `保存于 ${stamp(resum.saved_at)}` : "暂无"}${latest && latest !== resum ? ` · 最新 ${ckShort(latest)}` : ""}</div></div>
        <div class="tile"><div class="k">磁盘占用</div><div class="v num">${disk >= 1000 ? (disk / 1000).toFixed(2) + " TB" : disk.toFixed(0) + " GB"}</div><div class="d">HF 导出 + Megatron + 初始化转换</div></div>
      </div>`;
    root.appendChild(t);

    // ---- Table C1: inventory
    const s1 = sec(root, "1", "检查点清单", "按训练阶段排列。训练进度为保存时的累计训练 token 与距该阶段开始的墙钟时间；RL 另列累计进入梯度的题组数。");
    tabNo++;
    const row = (i) => {
      const e = ev(i), m = e ? e.metrics : null, pr = m && m.paired, ci = m ? ciOf(e, "pass@1", "n") : [null, null], a = i.artifacts || {};
      const pg = i.progress || {}, prog = i.stage === "base" ? "—" : [pg.groups != null ? fmt(pg.groups, "int") + " 组" : null, pg.tokens ? fmt(pg.tokens, "compact") + " tok" : null, pg.hours != null ? pg.hours.toFixed(1) + " h" : null].filter(Boolean).join(" · ") || "—";
      const meg = i.stage === "base" ? "—" : a.megatron ? `${gb(a.megatron)} <span class="ok-t">可续训</span>` : `<span class="muted">已清理</span>`;
      const roles = i.roles.map((r) => (ROLE[r] ? `<span class="role ${ROLE[r][1]}">${ROLE[r][0]}</span>` : "")).join("");
      return `<tr class="${i.roles.includes("rl_init") ? "sel" : ""}"><td class="ckname">${esc(ckName(i))}${roles ? `<div>${roles}</div>` : ""}</td><td>${i.saved_at ? stamp(i.saved_at) : "—"}</td><td>${prog}</td>
        <td>${m ? pp(m["pass@1"]) + (ci[0] != null ? `<span class="ci">[${pp(ci[0])}, ${pp(ci[1])}]</span>` : "") : '<span class="muted">未评测</span>'}</td>
        <td>${m ? pp(m["pass@2"]) : "—"}</td><td>${m ? pp(m["pass@4"]) : "—"}</td>
        <td>${pr ? dpt(pr.d1) + dci(pr["ci/d1"]) : "—"}</td><td>${pr ? `<span class="up">${pr.up}↑</span> <span class="down">${pr.down}↓</span> <span class="muted">${pr.same}=</span>` : "—"}</td>
        <td>${i.stage === "base" ? "—" : gb(a.hf)}</td><td>${meg}</td></tr>`;
    };
    const tw = el("div", "table-wrap"), nc = 10;
    const grp = (st, title) => { const l = items.filter((i) => i.stage === st); return l.length ? `<tr class="grp"><td colspan="${nc}">${title}</td></tr>` + l.map(row).join("") : ""; };
    tw.innerHTML = `<table class="paper ck"><thead><tr><th>检查点</th><th>保存时间</th><th>训练进度</th><th>pass@1 [95% CI]</th><th>pass@2</th><th>pass@4</th><th>Δ pass@1（配对）</th><th>题数 ↑/↓/=</th><th>HF 导出</th><th>Megatron</th></tr></thead><tbody>
      ${grp("base", "参照")}${grp("sft", "SFT v1 · Δ 相对基座")}${grp("rl", `RL v1 · Δ 相对 ${init ? esc(ckName(init)) : "初始化"}`)}</tbody></table>`;
    s1.appendChild(tw);
    s1.appendChild(el("p", "caption", `<b>Table C${tabNo}.</b>检查点清单（held-out 指标单位为 %）。pass@k 为按题无偏估计；“—”表示采样数不足（RL 期间每题 2 次，没有 pass@4）。● 为 RL 初始化。SFT 检查点只有经过验收闸门的才评测；RL 检查点每 10 次更新评测一次。“已清理”表示该 RL 保存点的 Megatron 检查点已按保留策略删除，HF 导出仍在。`));

    // ---- Figure: held-out across checkpoints + paired deltas
    const s2 = sec(root, "2", "检查点之间的比较", "");
    const seq = evald, xi = new Map(seq.map((i, j) => [i.id, j])), lab = seq.map(ckShort);
    const byStage = (st) => seq.filter((i) => i.stage === st);
    const mkSeries = (k) => ["base", "sft", "rl"].map((st, j) => { const l = byStage(st); return { name: STAGE[st], color: Charts.palette()[[2, 0, 1][j]], x: l.map((i) => xi.get(i.id)), y: l.map((i) => ev(i).metrics[k] ?? null), lo: l.map((i) => ciOf(ev(i), k, k === "pass@1" ? "n" : null)[0]), hi: l.map((i) => ciOf(ev(i), k, k === "pass@1" ? "n" : null)[1]) }; }).filter((x) => x.x.length);
    const lineAcross = (k, title, i, d) => {
      const mk = (host, height) => Charts.line(host, { series: mkSeries(k), xMode: "ck" + (height ? "-modal" : ""), integerX: true, xMin: -0.4, xMax: seq.length - 0.6, xTicks: seq.map((_, j) => j), fmt: (v) => fmt(v, "pct"), xFmt: (v) => lab[Math.round(v)] ?? "", xLabel: "检查点", height: height || 190, sparseNote: false });
      return panel(title, letter(i), "", d, (h) => mk(h), () => openModal(title, d, seq.map((c) => ev(c).metrics[k]), "pct", (h) => mk(h, 420)));
    };
    const rlck = byStage("rl"), rx = rlck.map((i) => i.step);
    const dPanel = (key, title, i, d) => {
      const P = (c) => ev(c).metrics.paired || {};
      const mk = (host, height) => Charts.line(host, { series: [{ name: "Δ vs 初始化", color: runColor("rl"), x: rx, y: rlck.map((c) => P(c)[key] ?? null), lo: rlck.map((c) => (P(c)["ci/" + key] || [])[0] ?? null), hi: rlck.map((c) => (P(c)["ci/" + key] || [])[1] ?? null) }],
        refs: [{ y: 0, label: "= 初始化" }], xMode: "ckrl" + (height ? "-modal" : ""), integerX: true, xMin: 0, xMax: Math.max(10, ...rx), fmt: (v) => sgn(v) + " pt", xFmt: (v) => String(Math.round(v)), xLabel: "update", height: height || 190, sparseNote: false });
      return panel(title, letter(i), "", d, (h) => mk(h), () => openModal(title, d, rlck.map((c) => P(c)[key]), "num", (h) => mk(h, 420)));
    };
    const udPanel = (i) => {
      const P = (c) => ev(c).metrics.paired || {};
      const mk = (host, height) => Charts.line(host, { series: [{ name: "变好", color: css("--good"), x: rx, y: rlck.map((c) => P(c).up ?? null) }, { name: "变差", color: css("--crit"), x: rx, y: rlck.map((c) => P(c).down ?? null) }],
        xMode: "ckrl" + (height ? "-modal" : ""), integerX: true, xMin: 0, xMax: Math.max(10, ...rx), yMin: 0, fmt: (v) => String(Math.round(v)), xFmt: (v) => String(Math.round(v)), xLabel: "update", height: height || 190, sparseNote: false });
      return panel("逐题变化的题数", letter(i), "", "相对初始化，逐题通过率上升 / 下降的题数", (h) => mk(h), () => openModal("逐题变化的题数", "", [], "int", (h) => mk(h, 420)));
    };
    figure(s2, [
      lineAcross("pass@1", "pass@1 · 各检查点", 0, "竖线为按题自助法 95% CI"),
      lineAcross("pass@2", "pass@2 · 各检查点", 1, "×2 与 ×4 采样的评测在 k = 2 上可比"),
      dPanel("d1", "RL：Δ pass@1（配对）", 2, "同一批题上相对 RL 初始化的逐题差"),
      dPanel("d2", "RL：Δ pass@2（配对）", 3, "同上，pass@2"),
      udPanel(4),
    ], "检查点之间的比较。(a, b) 横轴按保存顺序排列（S = SFT step，R = RL update），颜色区分阶段；(c, d) RL 检查点相对其初始化的逐题配对差，虚线为 0，区间跨过 0 即尚不可分辨；(e) 配对差的符号分解——净变化小但两边题数都多，说明策略在变而评测噪声大。");

    // ---- private: task-level matrix
    const mx = ck.matrix;
    if (mx && mx.rows && mx.rows.length) {
      const s3 = sec(root, "3", "逐题结果" + (S.d.private ? ' <span class="muted">· 仅本地（真实题目 ID）</span>' : ""), `每格为该题在该检查点的通过数 / 有效采样数，颜色深浅为通过率。行按领域分组、组内按 RL 初始化的通过率排序；最后一列为最新 RL 评测相对初始化的变化。${S.d.private ? "" : "题目以匿名编号表示。"}配对差的“↑/↓”就是这张表最后一列的计数：大量题目在 ±1 次采样之间来回跳动，是单次评测噪声的直观来源。`);
      const cols = mx.cols, ci0 = cols.indexOf(ck.init), cl = cols.length - 1;
      const head = cols.map((c) => { const it = items.find((i) => i.eval_key === c); return `<th>${it ? ckShort(it) : esc(c)}</th>`; }).join("");
      let lastD = null;
      const body = mx.rows.map((r) => {
        const sep = r.d !== lastD ? `<tr class="grp"><td colspan="${cols.length + 2}">${esc(eLabel(r.d, r.d))}</td></tr>` : ""; lastD = r.d;
        const cell = (v) => (v ? `<td class="hm" style="--f:${(100 * v[0] / v[1]).toFixed(0)}%">${v[0]}/${v[1]}</td>` : `<td class="hm na">·</td>`);
        const fr = (v) => (v && v[1] ? v[0] / v[1] : null), a = fr(r.v[ci0]), b = cl > ci0 ? fr(r.v[cl]) : null;
        const dd = a != null && b != null ? b - a : null;
        return sep + `<tr><td class="mono small uid" title="${esc(r.uid)}">${esc(r.uid)}</td>${r.v.map(cell).join("")}<td class="${dd > 0 ? "up" : dd < 0 ? "down" : "muted"}">${dd == null ? "—" : dd === 0 ? "=" : sgn(dd, 0)}</td></tr>`;
      }).join("");
      const tw3 = el("div", "table-wrap");
      tw3.innerHTML = `<table class="paper heat"><thead><tr><th>题目</th>${head}<th>Δ</th></tr></thead><tbody>${body}</tbody></table>`;
      s3.appendChild(tw3);
      const paths = items.flatMap((i) => Object.entries(i.artifacts || {}).filter(([, a]) => a && a.path).map(([k, a]) => [ckName(i), k, a.path, a.gb]));
      if (paths.length) {
        const s4 = sec(root, "4", "产物路径 <span class=\"muted\">· 仅本地</span>", "");
        const tw4 = el("div", "table-wrap");
        tw4.innerHTML = `<table class="paper paths"><thead><tr><th>检查点</th><th>产物</th><th>路径</th><th>大小</th></tr></thead><tbody>${paths.map(([n, k, p, g]) => `<tr><td>${esc(n)}</td><td>${esc({ hf: "HF 导出", megatron: "Megatron", curriculum: "课程状态", init_torch_dist: "RL 初始化 torch_dist" }[k] || k)}</td><td class="mono small">${esc(p)}</td><td>${g != null ? g.toFixed(1) + " GB" : "—"}</td></tr>`).join("")}</tbody></table>`;
        s4.appendChild(tw4);
      }
    }
  }

  // ------------------------------------------------------------------ all-metrics explorer
  function renderMetrics(root) {
    const all = [];
    for (const r of S.d.runs) for (const t of Object.keys(r.raw || r.series)) all.push([r, t]);
    const groups = {}; for (const [r, t] of all) (groups[`${r.kind.toUpperCase()} · ${t.split("/")[0]}`] ||= []).push([r, t]);
    const names = Object.keys(groups).sort((a, b) => (a.startsWith("RL") === b.startsWith("RL") ? a.localeCompare(b) : a.startsWith("RL") ? -1 : 1));
    if (!S.group || !groups[S.group]) S.group = names[0];
    root.appendChild(el("div", "titleblock", `<h1>All metrics</h1><div class="byline"><span>${S.d.private ? "本地完整版" : "本页公开"}的全部 ${all.length} 条曲线；点击任意图放大。</span></div>`));
    const ex = el("div", "explorer"), side = el("div", "tree"), mainc = el("div");
    side.innerHTML = `<input class="search" placeholder="筛选指标…" value="${esc(S.q)}"><div></div>`;
    const list = side.lastChild;
    const drawList = () => { const q = S.q.toLowerCase(); list.innerHTML = names.map((g) => { const n = groups[g].filter(([, t]) => t.toLowerCase().includes(q)).length; return n ? `<a data-g="${esc(g)}" class="${g === S.group && !q ? "on" : ""}"><span>${esc(g)}</span><span class="muted">${n}</span></a>` : ""; }).join("");
      list.querySelectorAll("a").forEach((a) => (a.onclick = () => { S.group = a.dataset.g; S.q = ""; side.querySelector("input").value = ""; drawList(); drawMain(); })); };
    const drawMain = () => {
      draws.length = 0; mainc.innerHTML = ""; mainc.appendChild(controls());
      const q = S.q.toLowerCase(), items = q ? all.filter(([, t]) => t.toLowerCase().includes(q)) : groups[S.group];
      const g = el("div", "figgrid"); items.slice(0, 60).forEach(([r, t], i) => g.appendChild(metricPanel(r, { title: t, tags: t, raw: !!r.raw, desc: `${r.label}${desc((r.aliases || {})[t] || t) ? " · " + desc((r.aliases || {})[t] || t) : ""}` }, i % 26))); mainc.appendChild(g);
    };
    side.querySelector("input").oninput = (e) => { S.q = e.target.value; drawList(); drawMain(); };
    ex.appendChild(side); ex.appendChild(mainc); root.appendChild(ex); drawList(); drawMain();
  }

  // ------------------------------------------------------------------ methods
  function renderMethods(root) {
    const m = el("article", "methods");
    m.innerHTML = `<h1>Methods</h1><p class="muted sans small">训练配方概述 · 为避免复制，本节只描述方法结构，不公开数据来源、题目、超参数与工程细节。</p>
      <h2><span class="no">1</span>目标</h2>
      <p>让一个 4B 参数的 dense 模型在真实的软件工程与命令行任务上，像一个独立的智能体一样工作：阅读代码库、运行命令、修改文件、自行验证，直到任务完成。每道题都在独立的容器沙箱中执行，包含真实的代码仓库与工具链；任务是否完成只由隐藏的可执行测试判定。单条轨迹可以长达上百轮交互、十万级 token。</p>
      <h2><span class="no">2</span>整体流程</h2>
      <figure><div class="pipeline">
        <div><b>环境与题库</b><span>可复现的容器化任务；先用参考解验证判分器</span></div>
        <div><b>教师轨迹</b><span>更强的模型在同一智能体框架下解题</span></div>
        <div><b>蒸馏 SFT</b><span>只保留测试通过的轨迹</span></div>
        <div><b>验收闸门</b><span>held-out 开发集选择 RL 初始化</span></div>
        <div><b>强化学习</b><span>可执行测试作为唯一奖励</span></div>
        <div><b>最终评测</b><span>私有测试集，仅评一次</span></div>
      </div><p class="caption"><b>Figure M1.</b>训练流程。每个阶段都有独立的验收标准，未通过则不进入下一阶段。</p></figure>
      <h2><span class="no">3</span>环境与奖励</h2>
      <ul><li>题目覆盖 Python 与多语言的软件工程修复任务，以及终端操作类任务；入库前都用参考解跑通判分器，排除“不可解”或“判分器有误”的题。</li>
      <li>智能体使用通用的编码智能体框架（shell 与文件编辑工具），SFT、RL 与评测使用<b>同一套</b>框架，避免训练与评测的行为分布不一致。</li>
      <li>奖励是二值的：隐藏测试全部通过为 1，否则为 0。不使用模型打分或过程奖励。</li>
      <li>区分两类失败：沙箱或网络等基础设施故障的会话直接丢弃，不计奖励也不参与训练；由模型自身动作导致的环境损坏按失败计，避免模型学会“弄坏环境以逃避判分”。</li></ul>
      <h2><span class="no">4</span>阶段一：蒸馏 SFT</h2>
      <p>更强的教师模型在与学生完全相同的框架和预算下解题，每题采样多次，只保留通过测试的轨迹（拒绝采样），并按学生模型自己的对话模板重新渲染。损失只计算在 assistant token 上。训练中按固定间隔保存检查点，用 held-out 开发集做验收：pass@1 必须上升、pass@4 不得下降、策略熵不得明显坍缩——后两条是为了给 RL 保留探索空间。满足条件且 pass@1 最高的检查点被选作 RL 初始化。</p>
      <h2><span class="no">5</span>阶段二：强化学习</h2>
      <ul><li><b>目标函数：</b>组相对策略梯度。每题采样一组 rollout，以组内平均奖励为基线计算优势；损失按 token 平均；不加 KL 惩罚与熵奖励。</li>
      <li><b>离策略校正：</b>rollout 由独立的推理引擎生成，训练引擎与之存在数值差异；用截断的重要性权重修正，并屏蔽权重越界的 token。</li>
      <li><b>异步 rollout：</b>长程轨迹耗时差异极大，rollout 与训练异步进行，并对策略滞后设上限。</li>
      <li><b>有效样本：</b>组内奖励全同的题组优势为零，直接过滤，每次更新都凑满固定数量的“有差异”题组。</li>
      <li><b>自适应课程：</b>根据每题的历史通过率，把题目在“活跃 / 已掌握 / 过难”之间迁移，并持续引入未见过的题，使采样预算集中在当前模型可学习的区间。</li>
      <li><b>长程预算：</b>上下文、单轮生成长度、交互轮数和墙钟时间都有上限，超出即截断并按失败计。</li></ul>
      <h2><span class="no">6</span>评测协议</h2>
      <p>开发集由训练中从不出现的题目组成，覆盖与训练相同的领域。SFT 验收每题独立采样 4 次，RL 期间每 10 次更新评测一次、每题采样 2 次（温度 1.0）。pass@k 按题用无偏估计计算后平均，所以采样次数不同的评测在 k ≤ 2 时可直接比较；区间用按题自助法估计，模型之间的比较用同一批题上的逐题配对差。评测用于发现退化与选择检查点；最终的私有测试集只对最终模型评测一次，不参与任何决策。</p>
      <h2><span class="no">7</span>稳定性监控</h2>
      <p>训练由一个监督进程全天候看护：出现 NaN、策略熵低于 0.1、训推概率差连续超过阈值、或一小时内全部会话都是基础设施失败时，自动停止训练并告警；梯度尖峰、屏蔽率升高、基础设施失败率超过 10%、held-out 指标连续低于初始化等情况触发告警。崩溃后从最近检查点自动恢复。</p>
      <div class="note">本页公开全部训练曲线（中性命名）、held-out 逐题结果（匿名题号）、同题行为统计、检查点清单与采样器事件（去除题名）。题目身份、数据来源与规模、教师模型、全部超参数、课程调度规则与工程实现均未公开。</div>
      ${S.d.private && S.d.recipe ? `<h2><span class="no">A</span>完整配方 <span class="muted">· 仅本地，不对外发布</span></h2>
      <table class="paper recipe"><tbody>${S.d.recipe.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</tbody></table>` : ""}
      <h2><span class="no">8</span>指标释义</h2>
      <dl class="glossary">${Object.entries(DESC).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
    root.appendChild(m);
  }

  // ------------------------------------------------------------------ modal
  function openModal(title, description, vals, kind, drawFn) {
    $("modal").classList.remove("hidden"); $("modal-title").textContent = title; $("modal-desc").textContent = description || "";
    const v = vals.filter((x) => x != null);
    $("modal-stats").innerHTML = v.length ? `<span>last ${fmt(v[v.length - 1], kind)}</span><span>min ${fmt(Math.min(...v), kind)}</span><span>max ${fmt(Math.max(...v), kind)}</span><span>n ${v.length}</span>` : "";
    const host = $("modal-chart"); Charts.dispose(host); drawFn(host);
  }
  document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => $("modal").classList.add("hidden")));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("modal").classList.add("hidden"); });

  // ------------------------------------------------------------------ shell
  function render() {
    const root = $("main"); draws.length = 0; root.querySelectorAll(".chart-host").forEach(Charts.dispose); root.innerHTML = "";
    document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.view === S.view));
    if (!S.d) { root.appendChild(el("div", "empty", S.err ? "数据暂时无法加载，稍后自动重试。" : "loading…")); return; }
    ({ report: renderReport, checkpoints: renderCheckpoints, metrics: renderMetrics, methods: renderMethods })[S.view](root);
    const live = S.d.runs.some((r) => r.mode === "live");
    $("nav-status").innerHTML = `${S.d.private ? '<span class="badge">PRIVATE</span>' : ""}<span class="dot ${live ? "live" : ""}"></span>${live ? "live" : "idle"} · ${stamp(S.d.exported_at).slice(5)}`;
    if (!PUBLIC) document.querySelector(".kicker").setAttribute("href", "https://dreamax.pages.dev/train/qwen35-4b/");
    if (S.d.private) document.querySelector(".foot span").textContent = "本地完整版：含题目 ID、真实数据集名与完整配方，勿外传。公开版：dreamax.pages.dev/train/qwen35-4b/";
    $("foot-updated").textContent = `数据导出 ${stamp(S.d.exported_at)} · 发布 ${stamp(S.d.published_at)}`;
  }
  async function poll() {
    try { await load(); S.err = null; if (!(S.view === "metrics" && document.activeElement?.classList.contains("search")) && $("modal").classList.contains("hidden")) render(); }
    catch (e) { S.err = e; if (!S.d) render(); }
  }
  function route() { const v = (location.hash.slice(1) || "report").split("/")[0]; S.view = ["report", "checkpoints", "metrics", "methods"].includes(v) ? v : "report"; render(); window.scrollTo(0, 0); }
  window.addEventListener("hashchange", route);
  let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => draws.forEach((d) => d()), 120); });
  $("theme-toggle").onclick = () => { const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = t; localStorage.setItem("dmx-theme", t); render(); };
  const loop = async () => { await poll(); setTimeout(loop, PUBLIC ? 120000 : 15000); };
  route(); loop();
})();
