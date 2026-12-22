#!/usr/bin/env bun
import { app } from "../../src/index.ts";
import { def } from "./app.ts";
import { dashboardCommand } from "./preview.ts";
import { station } from "./station.ts";

const service = station(def);
await app({ ...def, methods: service.methods, commands: {
  host: service.command,
  preview: dashboardCommand(def, "preview"),
  rehearse: dashboardCommand(def, "rehearse"),
  dashboard: dashboardCommand(def, "dashboard"),
  manage: dashboardCommand(def, "manage"),
  develop: dashboardCommand(def, "develop"),
} });
