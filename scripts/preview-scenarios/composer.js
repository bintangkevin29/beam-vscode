// Composer scenario (?scenario=composer): the options of the real CLI in parameterized mode, and a realistic answer to `set-option`.
// Each chat has its own agent process, so the model, its parameters and the mode belong to one chat. Changing the model resets the parameters to the new model's defaults, as the CLI does. Hovering a model row opens its effort flyout, which sends `set-option` with `after` so both changes go in one message.
// Extra query parameters: model=<id> (the first selected model, default claude-opus-5-5), pinned=<name>[,<name>] (pinned commands or skills, for example pinned=split-to-prs,goal), multitask=1 (the Multitask toggle starts on, and each sent message shows the Multitask chip), busy=1 (chat c1 runs until it is cancelled; use it with empty=1, then type a message to get the send menu with Steer, Interrupt and Queue, and the queue strip), many=1 (a long model list), noflyout=1 (no catalog, as in variants mode: the flat list without a flyout), connecting=1 (chat c1 shows the fallback pickers, the three modes and a model button without a name, for 3 seconds, then gets its options; use it with empty=1).
(() => {
  const query = new URLSearchParams(location.search);
  const levels = (names) => names.map((value) => ({ value, name: value === "xhigh" ? "Extra High" : value[0].toUpperCase() + value.slice(1) }));
  const onOff = [
    { value: "false", name: "Off" },
    { value: "true", name: "On" },
  ];
  const sizes = (...values) => values.map((value) => ({ value, name: value }));
  const parameters = (model) =>
    ({
      "claude-opus-5-5": [
        { id: "context", name: "Context", category: "model_config", values: sizes("300k", "1m"), currentValue: "300k" },
        { id: "effort", name: "Effort", category: "thought_level", values: levels(["low", "medium", "high", "xhigh", "max"]), currentValue: "medium" },
        { id: "fast", name: "Fast", category: "model_config", values: onOff, currentValue: "false" },
      ],
      "gpt-5.6-sol": [
        { id: "context", name: "Context", category: "model_config", values: sizes("272k", "1m"), currentValue: "272k" },
        { id: "reasoning", name: "Reasoning", category: "thought_level", values: levels(["none", "low", "medium", "high", "xhigh", "max"]), currentValue: "medium" },
        { id: "fast", name: "Fast", category: "model_config", values: onOff, currentValue: "false" },
      ],
      "composer-2.5": [{ id: "fast", name: "Fast", category: "model_config", values: onOff, currentValue: "true" }],
      "gemini-3.1-pro": [],
      "auto-smart": [{ id: "optimize_for", name: "Optimize For", category: "model_config", values: [{ value: "intelligence", name: "Intelligence" }, { value: "balanced", name: "Balanced" }, { value: "cost", name: "Cost" }], currentValue: "balanced" }],
      // The real CLI sends no option for a parameter with one value; this one makes the read-only effort pill visible.
      "gemini-4-argon": [{ id: "reasoning_effort", name: "Reasoning Effort", category: "thought_level", values: levels(["medium"]), currentValue: "medium" }],
    })[model] ?? [];
  const models = [
    { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
    { value: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
    { value: "composer-2.5", name: "Composer 2.5" },
    { value: "gemini-3.1-pro", name: "Gemini 3.1 Pro" },
    { value: "gemini-4-argon", name: "Gemini 4 Argon" },
    { value: "auto-smart", name: "Auto" },
  ];
  // The real account has 46 models. many=1 adds 40 more rows, to see the model list scroll.
  if (query.get("many") === "1") for (let index = 1; index <= 40; index++) models.push({ value: `model-${index}`, name: `Model ${index}` });
  const modes = [
    { value: "agent", name: "Agent" },
    { value: "plan", name: "Plan" },
    { value: "ask", name: "Ask" },
  ];

  const first = models.some((entry) => entry.value === query.get("model")) ? query.get("model") : "claude-opus-5-5";
  // Per chat: the model, its parameters and the mode. A chat that has not changed anything has the first model.
  const stateOf = {};
  const get = (id) => (stateOf[id] ??= { model: first, extras: parameters(first), mode: "agent" });
  const optionsFor = (id) => {
    const state = get(id);
    return [
      { id: "model", name: "Model", category: "model", currentValue: state.model, values: models },
      { id: "mode", name: "Mode", category: "mode", currentValue: state.mode, values: modes },
      ...state.extras,
    ];
  };
  const sync = (ids) => {
    defaultOptions.splice(0, defaultOptions.length, ...optionsFor("new"));
    for (const id of ids) {
      optionsById[id] = optionsFor(id);
      setStatus(id, chats.find((chat) => chat.id === id)?.status ?? "idle");
    }
  };

  // The CLI's commands and skills. The "Pin" pill shows once the list is there; pinned=<name>,<name> starts with pinned ones.
  const commandList = [
    { name: "goal", description: "Set a goal and keep working until it is met" },
    { name: "loop", description: "Run a prompt or skill in this session on a recurring interval" },
    { name: "multi-model-review", description: "Review the change with several models and merge the findings" },
    { name: "split-to-prs", description: "Split current work into small reviewable PRs" },
  ];

  const original = window.acquireVsCodeApi;
  window.acquireVsCodeApi = () => {
    const api = original();
    return {
      postMessage(message) {
        if (message.type !== "set-option") return api.postMessage(message);
        window.beamPosted.push(message);
        console.log("to extension", JSON.stringify(message));
        const { chatId } = message;
        const state = get(chatId);
        // The message can carry the model and, after it, the effort: the effort option belongs to the new model.
        for (const change of [message, message.after].filter(Boolean)) {
          if (change.id === "mode") state.mode = change.value;
          else if (change.id === "model") {
            state.model = change.value;
            state.extras = parameters(change.value);
          } else if (change.id === "effort" || change.id === "reasoning" || change.id === "reasoning_effort") {
            state.extras = state.extras.map((option) => (option.category === "thought_level" ? { ...option, currentValue: change.value } : option));
          } else state.extras = state.extras.map((option) => (option.id === change.id ? { ...option, currentValue: change.value } : option));
        }
        sync([chatId]);
      },
    };
  };

  window.beamScenarios.push(() => {
    sync(chats.map((chat) => chat.id));
    // The parameters of every model, for the effort flyout: a session lists only its own model's. noflyout=1 keeps the flat list, as variants mode does.
    if (query.get("noflyout") !== "1") {
      window.beamCatalog = Object.fromEntries(models.map((entry) => [entry.value, parameters(entry.value)]).filter(([, options]) => options.length));
      send({ type: "model-catalog", catalog: window.beamCatalog });
      window.beamExecutors = { "claude-opus-5-5": "claude-opus-5-5-medium", "gpt-5.6-sol": "gpt-5.6-sol-medium" };
      send({ type: "executors", executors: window.beamExecutors });
    }
    if (query.get("busy") === "1") setStatus("c1", "running", { last: "Working…" });
    send({ type: "commands", commands: commandList });
    if (query.has("pinned")) send({ type: "pinned", names: query.get("pinned").split(",") });
    if (query.get("multitask") === "1") send({ type: "multitask", on: true });
    if (query.get("connecting") === "1") {
      const modes = [["agent", "Agent"], ["plan", "Plan"], ["ask", "Ask"]].map(([value, name]) => ({ value, name }));
      sendChat("c1", { type: "state", status: "idle", options: [{ id: "mode", name: "Mode", category: "mode", currentValue: "agent", values: modes }, { id: "model", name: "Model", category: "model", currentValue: "", values: [] }] });
      setTimeout(() => sendChat("c1", { type: "state", status: "idle", options: optionsFor("c1") }), 3000);
    }
  });
})();
