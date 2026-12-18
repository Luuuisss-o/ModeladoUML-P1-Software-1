export function LayoutNotice({ notice, busy, onUndo, onDismiss }) {
  return <aside className="import-warning layout-notice" role="status"><strong>Ordenar diagrama</strong><span>{notice.message}</span>{onUndo && notice.undo?.length > 0 && <button type="button" className="ghost" onClick={onUndo} disabled={busy}>Deshacer</button>}<button type="button" className="ghost" onClick={onDismiss}>Ocultar</button></aside>;
}
