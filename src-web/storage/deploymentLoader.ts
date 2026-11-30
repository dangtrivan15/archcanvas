import { parseDocument } from 'yaml';
import type { FileSystem } from '../platform/fileSystem';
import { Deployment, SUPPORTED_DEPLOYMENT_VERSIONS } from '../types/deploymentSchema';
import type { LoadIssue } from './fileResolver';
import { reasonOf, yamlErrorsText } from './errorText';
import { hasConflictMarkers } from './yamlCodec';

export const DEPLOYMENTS_DIR = '.archcanvas/deployments';

export interface LoadedDeployment {
  name: string;
  filePath: string;
  data: Deployment;
}

const YAML_EXT = /\.ya?ml$/;

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  return path.length === 0 ? '(root)' : path.map(String).join('.');
}

/**
 * Load every `.archcanvas/deployments/*.yaml|yml`. Deployments are optional, and a
 * broken file becomes a LoadIssue without affecting canvases or other deployments.
 */
export async function loadDeployments(
  fs: FileSystem,
): Promise<{ deployments: LoadedDeployment[]; issues: LoadIssue[] }> {
  const deployments: LoadedDeployment[] = [];
  const issues: LoadIssue[] = [];

  let names: string[];
  try {
    // Only an absent directory is quiet; any other failure must not read as "no deployments".
    if (!(await fs.exists(DEPLOYMENTS_DIR))) return { deployments, issues };
    names = await fs.listFiles(DEPLOYMENTS_DIR);
  } catch (err) {
    issues.push({
      code: 'file-unparseable',
      severity: 'error',
      file: DEPLOYMENTS_DIR,
      message: `Cannot read ${DEPLOYMENTS_DIR}: ${reasonOf(err)}`,
    });
    return { deployments, issues };
  }

  const claimedBy = new Map<string, string>();
  for (const fileName of names.filter((n) => YAML_EXT.test(n)).sort()) {
    const name = fileName.replace(YAML_EXT, '');
    const filePath = `${DEPLOYMENTS_DIR}/${fileName}`;
    const issue = (code: LoadIssue['code'], message: string) =>
      issues.push({ code, severity: 'error', file: filePath, deployment: name, message });

    // `d.yaml` and `d.yml` both name deployment `d`; the first in sorted order keeps it.
    const first = claimedBy.get(name);
    if (first !== undefined) {
      issue('deployment-duplicate', `Deployment '${name}' is already defined by ${first}; this file is skipped`);
      continue;
    }
    claimedBy.set(name, filePath);

    let content: string;
    try {
      content = await fs.readFile(filePath);
    } catch (err) {
      issue('file-unparseable', `Cannot read ${filePath}: ${reasonOf(err)}`);
      continue;
    }

    const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
    if (hasConflictMarkers(text)) {
      issue('file-unparseable', 'File contains merge-conflict markers');
      continue;
    }

    const doc = parseDocument(text);
    if (doc.errors.length > 0) {
      issue('file-unparseable', `Invalid YAML: ${yamlErrorsText(doc.errors)}`);
      continue;
    }

    const raw: unknown = doc.toJSON();
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      issue('file-invalid', 'Document is empty or not a mapping');
      continue;
    }

    const version = (raw as Record<string, unknown>).apiVersion;
    if (version !== undefined && !(typeof version === 'string' && SUPPORTED_DEPLOYMENT_VERSIONS.includes(version))) {
      issue(
        'version-unsupported',
        `Unsupported apiVersion '${String(version)}' (supported: ${SUPPORTED_DEPLOYMENT_VERSIONS.join(', ')})`,
      );
      continue;
    }

    const result = Deployment.safeParse(raw);
    if (!result.success) {
      const detail = result.error.issues.map((i) => `${formatPath(i.path)}: ${i.message}`).join(', ');
      issue('file-invalid', `Schema validation failed: ${detail}`);
      continue;
    }

    deployments.push({ name, filePath, data: result.data as Deployment });
  }

  return { deployments, issues };
}
