// Missing prerequisites fail the interoperability run instead of skipping it.
export default function requireEnv() {
  const missing = [
    "SESSION_STORE_MONGODB_URL",
    "SESSION_STORE_PYTHON",
    "SESSION_STORE_PYTHON_REFERENCE",
  ].filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(
      `Set ${missing.join(", ")} (bash session-store/interop/setup.sh writes them)`,
    );
  }
}
