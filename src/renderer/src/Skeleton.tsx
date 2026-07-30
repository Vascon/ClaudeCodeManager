export function SkeletonLine({
  width = '100%',
  height = 12,
  className = ''
}: {
  width?: number | string
  height?: number
  className?: string
}) {
  return (
    <div
      className={`skeleton-line ${className}`}
      style={{ width, height }}
      aria-hidden
    />
  )
}

export function SessionListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="session-list session-list-skeleton" aria-busy="true" aria-label="Loading sessions">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="session-row skeleton-session-row">
          <div className="session-item skeleton-session-item">
            <SkeletonLine width={`${58 + ((i * 17) % 30)}%`} height={14} />
            <SkeletonLine width={`${40 + ((i * 13) % 25)}%`} height={10} className="skeleton-gap" />
          </div>
          <div className="skeleton-hourglass" />
        </div>
      ))}
    </div>
  )
}

export function UsagePanelSkeleton() {
  return (
    <div className="usage-panel usage-panel-skeleton" aria-busy="true" aria-label="Loading usage">
      {[0, 1].map((i) => (
        <div key={i} className="usage-row">
          <SkeletonLine width={28} height={10} />
          <div className="skeleton-bar" />
          <SkeletonLine width={28} height={10} />
          <SkeletonLine width={36} height={10} />
        </div>
      ))}
    </div>
  )
}

export function FooterStatusSkeleton() {
  return (
    <div className="sidebar-footer-status" aria-busy="true">
      <SkeletonLine width="70%" height={11} />
    </div>
  )
}

export function ChatSkeleton() {
  return (
    <div className="chat-skeleton" aria-busy="true" aria-label="Loading conversation">
      <div className="chat-skeleton-block user">
        <SkeletonLine width="42%" height={12} />
        <SkeletonLine width="70%" height={12} className="skeleton-gap" />
      </div>
      <div className="chat-skeleton-block assistant">
        <SkeletonLine width="55%" height={12} />
        <SkeletonLine width="88%" height={12} className="skeleton-gap" />
        <SkeletonLine width="76%" height={12} className="skeleton-gap" />
        <SkeletonLine width="64%" height={12} className="skeleton-gap" />
      </div>
      <div className="chat-skeleton-block user">
        <SkeletonLine width="36%" height={12} />
      </div>
      <div className="chat-skeleton-block assistant">
        <SkeletonLine width="60%" height={12} />
        <SkeletonLine width="82%" height={12} className="skeleton-gap" />
        <SkeletonLine width="48%" height={12} className="skeleton-gap" />
      </div>
    </div>
  )
}

export function MainEmptySkeleton() {
  return (
    <div className="empty empty-skeleton" aria-busy="true">
      <SkeletonLine width={180} height={22} />
      <SkeletonLine width={280} height={12} className="skeleton-gap" />
      <SkeletonLine width={240} height={12} className="skeleton-gap" />
    </div>
  )
}
