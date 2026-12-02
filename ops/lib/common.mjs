// Спільне для скриптів ops: оточення, запис файлів від імені користувача хоста, час.
import { chownSync, existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname } from "node:path";

export const RUN_ID = process.env.STAND_ID ?? "";
export const RUN_DIR = "/stand-run";
export const SECRETS_DIR = "/run/ops-secrets";
export const HANDOUTS_DIR = "/handouts";
export const PROJECT = process.env.COMPOSE_PROJECT ?? "lichylnyk";

const UID = Number(process.env.STAND_UID ?? 1000);
const GID = Number(process.env.STAND_GID ?? 1000);

function own(path) {
  // ops працює як root (сокет Docker); файли в run/ і handouts/ мають належати користувачу хоста.
  if (process.getuid?.() === 0) chownSync(path, UID, GID);
}

export function writeOut(path, data, mode = 0o644) {
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    own(dir);
  }
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n", { mode });
  own(path);
}

export function appendOut(path, line) {
  const fresh = !existsSync(path);
  appendFileSync(path, line + "\n");
  if (fresh) own(path);
}

export function readJson(path, fallback = undefined) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8"));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function utc(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function hhmm(ms) {
  return new Date(ms).toISOString().slice(11, 16);
}

export function log(msg) {
  console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);
}

export function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// Теги продукту: run/tags.json пише Makefile (git продукту на хості).
export function tagInfo(tag) {
  const tags = readJson(`${RUN_DIR}/tags.json`, {});
  return tags[tag];
}
