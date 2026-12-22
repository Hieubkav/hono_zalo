import { toast } from 'sonner'

export const notify = {
  success: (msg: string) => toast.success(msg),
  error: (msg: string) => toast.error(msg),
  info: (msg: string) => toast(msg),
}

export function confirmAction(opts: {
  title: string
  description?: string
  confirmLabel?: string
  onConfirm: () => void | Promise<void>
}) {
  toast(opts.title, {
    description: opts.description,
    duration: 8000,
    action: {
      label: opts.confirmLabel ?? 'Xóa',
      onClick: () => {
        Promise.resolve(opts.onConfirm()).catch((err) => {
          toast.error(err instanceof Error ? err.message : 'Thao tác thất bại')
        })
      },
    },
    cancel: {
      label: 'Hủy',
      onClick: () => {},
    },
  })
}
