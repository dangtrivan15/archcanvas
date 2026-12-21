import { describe, it, expect } from 'vitest'
import { PROJECT_FOLDER, MAIN_PATH, projectPath, PROJECT_API_VERSION, isProjectManifest } from '@/core/projectFolder'

describe('projectFolder', () => {
  it('MAIN_PATH is main.yaml inside the folder', () => {
    expect(projectPath('main.yaml')).toBe(MAIN_PATH)
  })
  it('projectPath joins under the folder', () => {
    expect(projectPath('nodedefs/x.yaml')).toBe(PROJECT_FOLDER + '/nodedefs/x.yaml')
  })
  it('empty rel gives the folder with a trailing slash', () => {
    expect(projectPath('')).toBe(PROJECT_FOLDER + '/')
  })
})

describe('isProjectManifest', () => {
  it('names the version', () => {
    expect(PROJECT_API_VERSION).toBe('archcanvas/v1')
  })
  it.each([
    'apiVersion: archcanvas/v1\nproject:\n  name: x\n',
    "apiVersion: 'archcanvas/v1'\n",
    'apiVersion: "archcanvas/v1"  # marker\n',
    'apiVersion: archcanvas/v1 # marker\n',
    'apiVersion:\tarchcanvas/v1\t\n',
    '\uFEFFapiVersion: archcanvas/v1\r\nnodes: [\n',
    'project:\n  name: x\napiVersion: archcanvas/v1\n',
  ])('accepts %j', (text) => {
    expect(isProjectManifest(text)).toBe(true)
  })
  it.each([
    'apiVersion: v1\nkind: ConfigMap\n',
    'project:\n  apiVersion: archcanvas/v1\n',
    'apiVersion: archcanvas/v10\n',
    'apiVersion: archcanvas/v1x\n',
    // Not YAML's `key: value`: no space after the colon, or a `#` that starts no comment.
    'apiVersion:archcanvas/v1\n',
    'apiVersion: archcanvas/v1#x\n',
    'apiVersion: "archcanvas/v1"#x\n',
    '',
  ])('rejects %j', (text) => {
    expect(isProjectManifest(text)).toBe(false)
  })
})
