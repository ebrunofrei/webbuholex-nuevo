import Link from "next/link";
import styles from "./workspace-shell.module.css";

export function WorkspaceHeader() {
  return (
    <header className={styles.header} data-shell="workspace">
      <Link href="/app" aria-label="MisharuDeep, inicio del espacio privado">
        <span>
          <strong>MisharuDeep</strong>
          <small>Inteligencia jurídica cognitiva · BúhoLex</small>
        </span>
      </Link>
      <div aria-label="Acciones del espacio privado">
        <span style={{ fontSize: "0.75rem", color: "var(--md-text-sidebar-muted, #8da4bc)", padding: "4px 8px" }}>
          Espacio Privado
        </span>
      </div>
    </header>
  );
}
