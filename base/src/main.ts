#!/usr/bin/env bun
import { app } from "../../src/index.ts";
import { def } from "./app.ts";

await app(def);
