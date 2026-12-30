// The supervisor owns the write end of stdin. Exit if it dies without signalling us.
process.stdin.once("end", () => {
  const timeout = setTimeout(() => process.exit(1), 5000);
  timeout.unref();
  process.kill(process.pid, "SIGTERM");
});
process.stdin.resume();
