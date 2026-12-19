import { useRef } from "react";
import { ChatLauncher } from "../../features/chat/ChatLauncher.jsx";

export function TopBar({ title, onBack, onExport, onExportXmi, onImportXmi, onImportCode = null, onAddClass, onMembers, onSql, sqlOpen = false, theme, onThemeToggle, onDeploy, chat = null, onAutoLayout = null, layoutBusy = false, diagramExport = null, onEstimate = null, onRequirements = null, onTimeline = null, onBranches = null }) {
  const nextTheme = theme === "dark" ? "claro" : "oscuro";
  const menuRef = useRef(null);
  const exportMenuRef = useRef(null);
  const closeMenu = () => { if (menuRef.current) menuRef.current.open = false; };
  const closeExportMenu = () => { if (exportMenuRef.current) exportMenuRef.current.open = false; };
  return <header>
    {onBack && <button className="ghost context-back" onClick={onBack}>← Volver</button>}
    <span className="topbar-title">{title || ""}</span>
    {onSql && <button className="ghost sql-button" onClick={onSql} aria-pressed={sqlOpen}>{sqlOpen ? "Ocultar SQL" : "SQL Editor"}</button>}
    {onMembers && <button className="ghost" onClick={onMembers}>Miembros</button>}
    {onAddClass && <button onClick={onAddClass}>＋ Clase</button>}
    {onAutoLayout && <button className="ghost" onClick={onAutoLayout} disabled={layoutBusy} title="Reubicar las clases automáticamente por niveles">{layoutBusy ? "Ordenando..." : "Ordenar"}</button>}
    {diagramExport && <details className="xmi-menu export-menu" ref={exportMenuRef}><summary className="ghost" aria-label="Abrir menú Exportar diagrama">{diagramExport.busy ? "Exportando..." : "Exportar"}</summary><div className="xmi-menu-items" role="menu">
      {diagramExport.formats.map((format) => <button key={format.id} className="ghost" role="menuitem" disabled={diagramExport.busy} onClick={() => { closeExportMenu(); diagramExport.onSelect(format.id); }}>{format.label}</button>)}
    </div></details>}
    {onBranches && <button className="ghost" onClick={onBranches} title="Ramas de diseño: explorar alternativas y fusionarlas">Ramas</button>}
    {onTimeline && <button className="ghost" onClick={onTimeline} title="Reproducir, comparar y restaurar versiones del diagrama">Historial</button>}
    {onRequirements && <button className="ghost" onClick={onRequirements} title="Requisitos y matriz de trazabilidad">Requisitos</button>}
    {onEstimate && <button className="ghost" onClick={onEstimate} title="Puntos de función y COCOMO II">Estimación</button>}
    {onExport && <button className="ghost" onClick={onExport}>Exportar ZIP</button>}
    {(onExportXmi || onImportXmi || onImportCode) && <details className="xmi-menu" ref={menuRef}><summary className="ghost" aria-label="Abrir menú XMI">XMI</summary><div className="xmi-menu-items" role="menu">
      {onExportXmi && <button className="ghost" role="menuitem" onClick={() => { closeMenu(); onExportXmi(); }}>Exportar XMI</button>}
      {onImportXmi && <button className="ghost" role="menuitem" onClick={() => { closeMenu(); onImportXmi(); }}>Importar XMI</button>}
      {onImportCode && <button className="ghost" role="menuitem" onClick={() => { closeMenu(); onImportCode(); }}>Importar desde código Java</button>}
    </div></details>}
    {onDeploy && <button onClick={onDeploy}>Desplegar</button>}
    {chat && <ChatLauncher onToggle={chat.onToggle} open={chat.open} unread={chat.unread} thinking={chat.thinking} />}
    <button className="ghost theme-toggle" onClick={onThemeToggle} title={`Activar modo ${nextTheme}`} aria-label={`Activar modo ${nextTheme}`}>{theme === "dark" ? "☼ Claro" : "☾ Oscuro"}</button>
  </header>;
}
