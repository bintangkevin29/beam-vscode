---
title: message after Stop repeats the stopped turn
author: maintainer
date: 2026-11-12
branch: master
id: l-20f68fb3
scope: repo
status: active
src: agent
touches:
  - "src/chat.ts#prompt"
  - src/chat-session.ts
---

On CLI 2026.11.11-b912975 (2026-11-12, session 30775aae), a prompt that the user stopped with Stop left no user message in the session's store.db at all, so the next plain message ("continue") reached an agent that had never seen it. Commit 2fef428 repeated stopped messages only for Steer, Interrupt and after a failed turn, so a plain message after Stop got nothing. ChatController.prompt now sends the steerPrompt note (kind interrupt) with any non-quiet message after a stopped turn, and resends the stopped turn's attachment blocks (chat.stoppedBlocks: paste resource_links into pasteDir, images, resources), because stoppedTexts holds only the typed text and the paste was half the prompt. Do not go back to repeating only on Steer/Interrupt.
