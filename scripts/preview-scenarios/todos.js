// To-dos scenario: `&scenario=todos`. Chat c1 gets the agent's live to-do list (`cursor/update_todos`) as the bar above the input box: a full list first, then merges that complete each item every 1.5 seconds.
// `&static=1` sends only the first full list and the first merge, and stops. `&done=1` sends the finished list at once. `&open=1` opens the list after the last update. Chat c2 gets a list that is only pending, and its bar shows the "Ask to update" button (idle chat, open items); c3 none.
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  const todo = (id, content, status) => ({ id, content, status });
  const send1 = (todos, merge) => sendChat("c1", { type: "todos", todos, merge });
  const steps = [
    () => send1([todo("1", "Read `src/chat.ts`", "in_progress"), todo("2", "Add the `todos` message to `protocol.ts`", "pending"), todo("3", "Render the bar", "pending"), todo("4", "Run the tests", "pending")], false),
    () => send1([todo("1", "Read `src/chat.ts`", "completed"), todo("2", "Add the `todos` message to `protocol.ts`", "in_progress")], true),
    () => send1([todo("2", "Add the `todos` message to `protocol.ts`", "completed"), todo("3", "Render the bar", "in_progress")], true),
    () => send1([todo("3", "Render the bar", "completed"), todo("4", "Run the tests", "in_progress")], true),
    () => send1([todo("4", "Run the tests", "completed")], true),
  ];
  if (params.get("done") === "1") {
    steps.forEach((step) => step());
  } else {
    const count = params.get("static") === "1" ? 2 : steps.length;
    steps.slice(0, count).forEach((step, index) => setTimeout(step, 300 + index * 1500));
  }
  if (params.get("open") === "1") setTimeout(() => document.querySelector(".todos-toggle")?.click(), params.get("done") === "1" ? 400 : 300 + 1500 * (params.get("static") === "1" ? 2 : steps.length) + 200);
  sendChat("c2", { type: "todos", merge: false, todos: [todo("1", "Not started yet", "pending"), todo("2", "Also pending", "pending")] });
});
