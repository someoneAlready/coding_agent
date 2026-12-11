import type { ClaudeApi } from '@shared/types'

declare global {
  interface Window {
    claude: ClaudeApi
  }
}

export {}
