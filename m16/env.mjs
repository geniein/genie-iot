import fs from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import os from "node:os";
export const ctx = "colima-m16";
export const docker = (...args) =>
  execFileSync("docker", ["--context", ctx, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
export function lab() {
  assert.equal(
    docker("context", "inspect", ctx, "--format", "{{.Endpoints.docker.Host}}"),
    "unix://" + os.homedir() + "/.colima/m16/docker.sock",
  );
  assert.equal(docker("port", "flow-m16-db-1", "5432"), "127.0.0.1:56416");
  const { LAB_PASSWORD } = JSON.parse(fs.readFileSync(".m16/credentials.json"));
  return {
    PATH: process.env.PATH,
    HOME: os.homedir(),
    DOCKER_CONTEXT: ctx,
    DATABASE_URL: "postgres://lab:" + LAB_PASSWORD + "@127.0.0.1:56416/m16",
  };
}
