import React from 'react'
import {
  ArrowLeft,
  Home,
  Volume2,
  Volume1,
  Power,
  RotateCcw,
  PanelLeftClose,
  ClipboardCopy,
  ClipboardPaste
} from 'lucide-react'
import { Button } from '@/components/ui/button'

interface ControlButtonsProps {
  isStreaming: boolean
  onAction: (action: string) => void
  onRotate: () => void
  onCollapsePanel?: () => void
  onSendClipboard?: () => void
  onPullClipboard?: () => void
  clipboardPullEnabled?: boolean
}

/**
 * 控制按钮组件
 * 控制按钮：返回、Home、音量+、音量-、Power、画面旋转
 */
export function ControlButtons({
  isStreaming,
  onAction,
  onRotate,
  onCollapsePanel,
  onSendClipboard,
  onPullClipboard,
  clipboardPullEnabled = true
}: ControlButtonsProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1 flex-shrink-0">
      {onCollapsePanel ? (
        <Button data-button-id="collapse-mirror" data-button-label="折叠投屏"
          type="button"
          variant="outline"
          size="icon"
          onClick={onCollapsePanel}
          className="h-12 w-12"
          title="折叠投屏"
          aria-label="折叠投屏"
        >
          <PanelLeftClose className="h-5 w-5" />
        </Button>
      ) : null}
      <Button data-button-id="back" data-button-label="返回"
        variant="outline"
        size="icon"
        onClick={() => onAction('back')}
        disabled={!isStreaming}
        className="h-12 w-12"
        title="返回"
      >
        <ArrowLeft className="h-5 w-5" />
      </Button>

      <Button data-button-id="home" data-button-label="Home"
        variant="outline"
        size="icon"
        onClick={() => onAction('home')}
        disabled={!isStreaming}
        className="h-12 w-12"
        title="Home"
      >
        <Home className="h-5 w-5" />
      </Button>

      <Button data-button-id="volume-up" data-button-label="音量+"
        variant="outline"
        size="icon"
        onClick={() => onAction('volumeUp')}
        disabled={!isStreaming}
        className="h-12 w-12"
        title="音量+"
      >
        <Volume2 className="h-5 w-5" />
      </Button>

      <Button data-button-id="volume-down" data-button-label="音量-"
        variant="outline"
        size="icon"
        onClick={() => onAction('volumeDown')}
        disabled={!isStreaming}
        className="h-12 w-12"
        title="音量-"
      >
        <Volume1 className="h-5 w-5" />
      </Button>

      <Button data-button-id="power" data-button-label="电源键"
        variant="outline"
        size="icon"
        onClick={() => onAction('power')}
        disabled={!isStreaming}
        className="h-12 w-12"
        title="电源键"
      >
        <Power className="h-5 w-5" />
      </Button>

      <Button data-button-id="rotate-ccw" data-button-label="逆时针旋转屏幕"
        variant="outline"
        size="icon"
        onClick={onRotate}
        disabled={!isStreaming}
        className="h-12 w-12"
        title="逆时针旋转屏幕"
      >
        <RotateCcw className="h-5 w-5" />
      </Button>
      {onSendClipboard ? (
        <Button data-button-id="send-clipboard" data-button-label="发送到手机"
          variant="outline"
          size="icon"
          onClick={onSendClipboard}
          disabled={!isStreaming}
          className="h-12 w-12"
          title="发送到手机"
        >
          <ClipboardPaste className="h-5 w-5" />
        </Button>
      ) : null}
      {onPullClipboard ? (
        <Button data-button-id="pull-clipboard" data-button-label="从手机取回"
          variant="outline"
          size="icon"
          onClick={onPullClipboard}
          disabled={!isStreaming || !clipboardPullEnabled}
          className="h-12 w-12"
          title="从手机取回"
        >
          <ClipboardCopy className="h-5 w-5" />
        </Button>
      ) : null}
    </div>
  )
}
