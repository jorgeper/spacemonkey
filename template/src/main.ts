#!/usr/bin/env bun
import { app } from "spacemonkey";
import { def } from "./app.ts";

// The whole program. `__name__ serve` is the core, `__name__ note add …` the command line, `__name__ mcp` the
// tools for an agent: all of them from the methods in methods.ts.
await app(def);
