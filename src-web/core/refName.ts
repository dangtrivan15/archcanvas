/**
 * A subsystem `ref` names a file directly inside `.archcanvas/`: letters, digits,
 * `_`, `-` and `.`, no folders, no leading dot, and the `.yaml` extension.
 */
const FLAT_YAML_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.yaml$/;

export function isFlatYamlName(s: string): boolean {
  return FLAT_YAML_NAME.test(s);
}
