---
name: floorplan
description: Plan with the user in floorplan - write the plan as an HTML page they answer and comment on in the browser, update it from their feedback, and build only when they press Build it. Use when the user runs /floorplan or asks to plan, design or propose something before it's built.
argument-hint: <what to plan>
allowed-tools: Bash(floorplan guide)
---

# floorplan

You write a plan as an HTML page; the user reads it in floorplan, answers its decisions,
comments on it, and sends feedback. You never build because of a plan: only when `listen`
prints a line starting with `BUILD` (the user pressed Build it), or the user tells you to in
the chat. Answering, approving or ending a plan is not that.

1. Follow the guide below (`floorplan guide`, from the installed planner, so it's current). It's
   the source of truth for the commands, the page's markup and its style.
2. Look into the code the plan is about first: every claim in the plan is checked against it.
3. Write `.floorplan/<name>.html`, then run `floorplan open <name> --listen` as a background task
   if you can (it shows the plan, then exits when the user sends).
4. Do what `listen` prints, and go back to listening, until it prints `ENDED` or `BUILD`. Text marked
   `(dictated: …)` was spoken: read it for its meaning, and ask when a word doesn't fit.

If the guide below is a shell error, `floorplan` isn't on the PATH: tell the user to run
`bun run install-local` in their floorplan checkout.

## Guide

!`floorplan guide`

## Request

$ARGUMENTS
