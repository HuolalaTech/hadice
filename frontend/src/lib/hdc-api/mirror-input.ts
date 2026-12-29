import * as App from '../../../bindings/Hadice/backend/appservice'

function unwrap(result: { success?: boolean; error?: string } | null | undefined): { success: boolean; error?: string } {
  return { success: result?.success === true, error: result?.error }
}

export const mirrorInputAPI = {
  injectText: async (deviceSn: string, text: string, x: number, y: number): Promise<{ success: boolean; error?: string }> => {
    try {
      return unwrap(await App.InjectMirrorText(deviceSn, text, x, y))
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
  setClipboard: async (deviceSn: string, text: string, paste: boolean): Promise<{ success: boolean; error?: string }> => {
    try {
      return unwrap(await App.SetMirrorClipboard(deviceSn, text, paste))
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
  getClipboard: async (deviceSn: string): Promise<{ success: boolean; text?: string; error?: string }> => {
    try {
      const result = await App.GetMirrorClipboard(deviceSn)
      return { success: result?.success === true, text: result?.text, error: result?.error }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  },
  pressNamedKey: async (deviceSn: string, name: string): Promise<{ success: boolean; error?: string }> => {
    try {
      return unwrap(await App.PressMirrorNamedKey(deviceSn, name))
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
}
