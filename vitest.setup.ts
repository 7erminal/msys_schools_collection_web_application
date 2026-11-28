import { vi } from 'vitest'

// The app's production default: an absolute API base (so tracing covers one origin).
vi.stubEnv('VITE_API_BASE_URL', 'https://app.msysconsultgh.com')
vi.stubEnv('VITE_TRACING_ENABLED', 'true')
