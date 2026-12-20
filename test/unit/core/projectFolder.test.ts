import { describe, it, expect } from 'vitest'
import { PROJECT_FOLDER, MAIN_PATH, projectPath } from '@/core/projectFolder'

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
