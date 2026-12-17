# Git Árbol

**Cliente Git de escritorio para Windows, visual, rápido y en español.** Ve el árbol de commits de todas tus ramas, trabaja con varios repositorios en pestañas, revisa diferencias lado a lado, crea y revisa pull requests y genera mensajes de commit con IA (Ollama en local o GitHub Copilot).

Usa el `git` que ya tienes instalado: no cambia tu configuración ni tus repositorios por su cuenta.

![Git Árbol](docs/screenshot.png)

## Descarga

1. Ve a **[Releases](../../releases/latest)** y descarga `GitArbol-<versión>-win-x64.zip`.
2. Descomprímelo en una carpeta (por ejemplo `C:\Programas\GitArbol`).
3. Abre **`GitArbol.exe`**.

> **Windows SmartScreen**: el ejecutable no está firmado digitalmente, así que la primera vez Windows puede mostrar
> "Windows protegió su PC". Pulsa **Más información → Ejecutar de todas formas**.

### Requisitos

| | |
|---|---|
| Sistema | Windows 10 u 11 de 64 bits |
| Obligatorio | [Git para Windows](https://git-scm.com/download/win) en el `PATH` |
| Opcional | [GitHub CLI](https://cli.github.com/) (`gh`) para pull requests, publicar repos y usar tu licencia de Copilot |
| Opcional | [Ollama](https://ollama.com/) para IA en local (por ejemplo `ollama pull qwen3.5:9b`) |

## Qué puedes hacer

### Ver y navegar el historial
- **Árbol de commits** de todas las ramas con foto del autor, título, fecha y SHA. Los stashes y los cambios sin confirmar aparecen como nodos.
- **¿La rama está en el origen?** Cada rama indica si existe en el remoto, si va por delante o por detrás (↑/↓) o si su rama remota se borró.
- **Barra lateral con buscador** (Ctrl+F con el foco en la barra lateral): ramas locales y remotas agrupadas por carpetas, pull requests, worktrees, stashes y etiquetas.
- **Pestañas**: un repositorio por pestaña (Ctrl+O para abrir, Ctrl+Tab para cambiar, Ctrl+W para cerrar).
- **Buscar un commit** (Ctrl+F con el foco en el árbol, o Ctrl+G desde cualquier sitio) por SHA, texto del mensaje o autor en todas las ramas, y saltar directo a él en el árbol (aunque sea muy antiguo).
- **Buscar archivos eliminados** (Ctrl+Shift+F): encuentra un archivo borrado en cualquier rama, mira todos sus cambios y restáuralo.

### Trabajar con ramas
- **Arrastra una rama sobre otra** para hacer merge, rebase o crear un pull request.
- **Clic derecho en una rama**: pull (también de ramas que no tienes abiertas), push, upstream, fast-forward, merge, rebase, renombrar, etiquetar, crear worktree…
- **Cambiar de rama sin perder nada**: si tienes cambios sin confirmar, se guardan solos en un stash.
- **Eliminar carpetas enteras de ramas** (`bug/`, `feature/`…): antes de borrar, comprueba si los cambios de cada rama ya están en el remoto (merge, squash, rebase o cherry-pick) para no perder trabajo.
- **Stashes**: aplicar, pop, renombrar, exportar como parche y ocultar del árbol.

### Cambios y commits
- **Visor de diferencias** lado a lado o unificado, con resaltado de sintaxis, cambios dentro de la línea y mapa de cambios.
- **Clic derecho en un archivo**: descartar, ignorar, guardar en stash, historial, blame, editar, abrir en el editor, crear parche…
- **Inicializar una carpeta** como repositorio (con `.gitignore` según el tipo de proyecto) y **publicarla en GitHub** con la cuenta que elijas.

### Pull requests e integraciones
- **Integraciones por perfil**: GitHub, GitHub Enterprise, GitLab, Bitbucket, Azure DevOps y Jira. Cada perfil tiene sus propias cuentas, pestañas y autor de commits.
- **Pull requests abiertos**: los tuyos, los asignados y los que esperan tu revisión, con su descripción, archivos y diferencias.
- **Tareas de Jira en la barra lateral**: eliges el tablero de Jira de cada repositorio (opcionalmente solo el sprint activo) y ves sus tareas sin asignar o las tuyas, filtrando por proyecto (el filtro se guarda por repositorio). Clic para ver la tarjeta; marca las que ya tienen rama.
- **Tarea de la rama siempre a mano**: la rama creada desde un ticket queda vinculada a su tarea; la clave y el estado aparecen junto a la rama en la barra superior y en el panel de cambios. La tarjeta tiene *Copiar todo* (título, datos, descripción y comentarios).
- **Modelo de Copilot**: elige el modelo (Claude, GPT, Gemini, MAI, Grok… o Automático) desde el menú de IA, con la lista de la CLI oficial.
- **Acciones por carpeta** en los cambios sin confirmar (vista Árbol): botón Preparar/Quitar en cada carpeta y clic derecho para descartar, guardar en stash o ignorar la carpeta entera.
- **Push rechazado** porque el remoto tiene commits nuevos: se explica el motivo, se listan los commits que faltan y un botón hace pull con rebase y vuelve a subir (nunca fuerza el push).
- **Eliminar ramas**: solo la local, solo la del origen o las dos a la vez. Antes de borrar se listan los commits que se perderían; las ramas principales no se borran del origen.
- **Fetch automático** al abrir un repositorio, al volver a la ventana y cada 5 minutos, con un resumen de las ramas nuevas, actualizadas y eliminadas. Doble clic en `origin/rama` cambia a tu rama local y la pone al día.
- **GitHub Actions**: la barra lateral muestra las ejecuciones recientes (todas o solo de tu rama) con su estado; puedes ver jobs y pasos, reejecutar, cancelar y lanzar workflows con `workflow_dispatch` eligiendo rama y parámetros.
- **Cuenta de GitHub por perfil**: fetch, pull y push usan la cuenta de GitHub conectada en el perfil activo (personal o del trabajo), en lugar de la única que guarda el gestor de credenciales de Windows.
- **OpenSpec**: si el repositorio usa OpenSpec, la barra lateral muestra sus cambios abiertos con el avance de las tareas; puedes ver propuesta, diseño, tareas y specs, y abrir el agente con `/opsx-apply`, `/opsx-update`, `/opsx-sync` o `/opsx-archive` (se detectan todos los `opsx-*` del repositorio). «Atender con IA» puede crear primero la propuesta (`/opsx-propose`) a partir de la tarea de Jira.
- **Reglas de IA del repositorio**: los mensajes de commit y los títulos de PR siguen las mismas reglas que Copilot en VS Code (`.vscode/settings.json` → `commitMessageGeneration.instructions`, `.github/copilot-commit-message.md`) y la regex del hook commit-msg de Husky.Net; si el título no la cumple, se corrige automáticamente. Puedes añadir reglas propias por repositorio.
- **Todas las tareas del tablero**: en la sección Jira, «Todas» muestra también las tareas asignadas a otras personas (con su responsable). Escribe una clave (p. ej. PEGA-6010) en el filtro para abrirla aunque no esté en la lista.
- **Cherry-pick**: clic derecho en un commit → «Cherry-pick en <rama>…», con opción de añadir «cherry picked from» (-x) o solo aplicar los cambios sin commit. Si hay conflictos, la barra superior permite continuar o abortar.
- **Filtro por autor**: pulsa la columna «Autor» (o clic derecho en un commit) para ver solo los commits de una o varias personas; el árbol sigue conectado.
- **Varias ramas en el mismo commit**: al soltar una rama encima, al pasar por encima se despliegan sus ramas para soltar sobre la que quieras (o, si sueltas en el grupo, Git Árbol pregunta sobre cuál hacer el merge, rebase o pull request).
- **Atender con IA**: desde la tarjeta de Jira, abre el proyecto en VS Code con un chat nuevo de Copilot en modo agente y la tarea pegada (con sus imágenes), o una terminal con Copilot CLI o Claude Code. Puede crear antes la rama de la tarea.
- **Hooks de Husky.Net**: si un commit falla porque faltan las herramientas de .NET del repo, Git Árbol ofrece ejecutar `dotnet tool restore` y reintentar.
- **Rama desde un ticket**: crea `feature/ABC-123-descripcion` (o `bugfix/`, según el tipo y las convenciones del repo) desde la base actualizada, y opcionalmente te asigna la tarea en Jira.
- **Tarjetas de Jira**: clic en la clave de una tarea (en un commit o en un PR) para ver su descripción con formato, las imágenes adjuntas (ampliables), los demás adjuntos, sus datos y los últimos comentarios.
- **Explicar rama con IA**: resume todos los commits de una rama respecto a su base (resumen, cambios principales y puntos a revisar). Desde el clic derecho en una rama o el menú de IA.
- **Contexto de Jira para la IA**: al explicar un commit o una rama, si mencionan una tarea de Jira, la IA recibe su descripción y añade un apartado *Relación con Jira* (qué cubre y qué parece faltar).
- **Conversación del PR**: comentarios generales, revisiones (aprobó / solicitó cambios) e hilos en el código con el fragmento comentado, respuestas y estado resuelto; clic en el archivo para ver su diff.
- **Último commit del PR**: su SHA aparece en el detalle; clic para ubicarlo en el árbol (trae la rama si no está).
- **Revisar**: aprobar, comentar o solicitar cambios, y pedir una revisión a **GitHub Copilot**.
- **Crear pull requests** con plantilla del repositorio, revisores, asignados, etiquetas y borrador.
- **Jira**: las claves tipo `ABC-123` en ramas, commits y PRs muestran la incidencia y su estado.

### Inteligencia artificial
Elige el proveedor desde el botón **IA** de la barra:
- **Ollama** (local, nada sale de tu equipo),
- **GitHub Copilot** con tu licencia (mediante la CLI oficial de Copilot),
- **GitHub Models**.

Sirve para generar el mensaje de commit (solo con los archivos preparados), explicar un commit, redactar un pull request rellenando la plantilla del repositorio y preparar un borrador de revisión.

## Privacidad y seguridad
- Los tokens de las integraciones se guardan **cifrados con el almacén de Windows (DPAPI)** y nunca se muestran en la interfaz.
- Con Copilot, la IA recibe solo el texto de los cambios: se ejecuta en una carpeta vacía y sin permiso para ejecutar comandos, leer o escribir archivos.
- Los datos de la app (perfiles, pestañas, ajustes) se guardan en `%APPDATA%\git-arbol`.

## Compilar desde el código

Necesitas [Node.js](https://nodejs.org/) 18 o superior.

```powershell
npm install
npm start                 # ejecutar en modo desarrollo
npm start -- C:\ruta\repo # abrir repositorios directamente
npm run dist              # generar dist\GitArbol-win32-x64\GitArbol.exe
```

Hecho con [Electron](https://www.electronjs.org/), HTML, CSS y JavaScript sin frameworks.

Variables para pruebas: `GIT_ARBOL_USERDATA` (carpeta de datos alternativa), `GIT_ARBOL_SHOT` (captura de pantalla) y `GIT_ARBOL_SHOT_JS` (script a ejecutar antes de la captura).

## Licencia

[MIT](LICENSE)
