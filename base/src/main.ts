#!/usr/bin/env bun
import { app } from "../../src/index.ts";
import { def } from "./app.ts";
import { previewCommand } from "./preview.ts";

await app({ ...def, commands: { preview: previewCommand(def) } });
