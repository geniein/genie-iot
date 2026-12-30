export function matchesGroup(d, rule) {
  return (
    !!rule &&
    d.team === rule.team &&
    !d.disabled &&
    !d.pendingApproval &&
    (!rule.app || d.app === rule.app) &&
    (!rule.group || d.group === rule.group) &&
    rule.tags.every((t) => d.tags?.includes(t))
  );
}
export function parseTags(text) {
  return [
    ...new Set(
      text
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].sort();
}
export function sameTargets(devices, expected) {
  return (
    Array.isArray(expected) &&
    expected.length === devices.length &&
    devices.every(
      (d, i) =>
        expected[i]?.id === d.id && expected[i].generation === d.generation,
    )
  );
}
export const targetList = (devices) =>
  devices.map(({ id, generation }) => ({ id, generation }));
