# curso-w — Guía de instalación y configuración del entorno

Backend en **NestJS + TypeScript** que expone un orquestador de agentes IA (Gemini 2.5 Flash via LangChain) con subagentes especializados e integración con WhatsApp.

---

## Requisitos previos

Antes de clonar o ejecutar el proyecto necesitás tener instalado lo siguiente en tu máquina.

---

### 1. Editor de código — VS Code (recomendado)

Descargá e instalá **Visual Studio Code** desde:
> https://code.visualstudio.com/

#### Extensiones recomendadas

Una vez abierto VS Code, instalá estas extensiones desde el panel de extensiones (`Ctrl+Shift+X`):

| Extensión | Para qué sirve |
|---|---|
| **ESLint** (`dbaeumer.vscode-eslint`) | Muestra errores de linting en tiempo real |
| **Prettier** (`esbenp.prettier-vscode`) | Formatea el código automáticamente |
| **NestJS Snippets** (`ashinzekene.nestjs`) | Snippets para módulos, servicios, etc. |
| **TypeScript Importer** (`pmneo.tsimporter`) | Auto-imports de TypeScript |
| **REST Client** (`humao.rest-client`) | Probar endpoints HTTP sin salir del editor |
| **GitLens** (`eamodio.gitlens`) | Historial de Git avanzado |
| **DotENV** (`mikestead.dotenv`) | Resaltado de sintaxis en archivos `.env` |

---

### 2. Node.js

Este proyecto requiere **Node.js v20 o superior** (LTS recomendado).

Descargá el instalador desde:
> https://nodejs.org/

Verificá la instalación:

```bash
node --version   # debe mostrar v20.x.x o superior
npm --version    # debe mostrar 10.x.x o superior
```

> **Tip:** Si necesitás manejar múltiples versiones de Node usá [nvm](https://github.com/nvm-sh/nvm) (Linux/Mac) o [nvm-windows](https://github.com/coreybutler/nvm-windows) (Windows).

---

### 3. NestJS CLI

La CLI de NestJS es necesaria para compilar y correr el proyecto.

```bash
npm install -g @nestjs/cli
```

Verificá la instalación:

```bash
nest --version   # debe mostrar 11.x.x o superior
```

---

### 4. Git

Para clonar el repositorio necesitás Git instalado:
> https://git-scm.com/downloads

Verificá:

```bash
git --version
```

---

## Variables de entorno

Creá un archivo `.env` en la raíz del proyecto con las siguientes variables:

```env
# API key de Google AI Studio para el orquestador
AGENT_ORCHESTRATOR_API_KEY=tu_api_key_aqui

# API key para los subagentes (puede ser la misma u otra para separar costos)
AGENT_PRODUCTS_API_KEY=tu_api_key_aqui

# Fallback genérico si no se definen las anteriores
GOOGLE_API_KEY=tu_api_key_aqui

# URL del backend propio de productos
BACKEND_URL=http://localhost:3001
```

Para obtener una API key de Google AI Studio:
> https://aistudio.google.com/apikey

> Sin ninguna API key el proyecto levanta igual pero las respuestas de IA se reemplazan con texto plano de fallback.

---

## Instalación del proyecto

```bash
# 1. Clonar el repositorio
git clone <url-del-repo>
cd curso-w

# 2. Instalar dependencias
npm install
```

---

## Ejecutar el proyecto

```bash
# Modo desarrollo con recarga automática (recomendado)
npm run start:dev

# Modo producción (requiere build previo)
npm run build
npm run start:prod
```

El servidor queda disponible en `http://localhost:3000`.

La documentación Swagger queda disponible en `http://localhost:3000/api`.

---

## Estructura del proyecto

```
src/
├── agent/
│   ├── agent.controller.ts               ← Endpoint HTTP POST /agent/run
│   ├── agent.module.ts                   ← Registro de módulos y providers
│   ├── agent.service.ts                  ← Orquestador principal de agentes
│   ├── products.subagent.service.ts      ← Subagente de productos propios
│   ├── sales-pokemon.subagent.service.ts ← Subagente de ventas Pokémon
│   └── weather.subagent.service.ts       ← Subagente de clima (Open Meteo)
└── whatsaap/
    └── whatsaap.service.ts               ← Integración con WhatsApp (Baileys)
```

---

## Dependencias principales

| Paquete | Versión | Para qué se usa |
|---|---|---|
| `@nestjs/common`, `@nestjs/core` | ^11 | Framework principal |
| `@nestjs/platform-express` | ^11 | Servidor HTTP con Express |
| `@nestjs/swagger` | ^11 | Documentación automática de la API |
| `@langchain/core` | ^1 | Motor de agentes y herramientas |
| `@langchain/google-genai` | ^2 | Integración con Gemini (Google AI) |
| `@google/generative-ai` | ^0.24 | SDK oficial de Google Generative AI |
| `@whiskeysockets/baileys` | ^7 | Integración con WhatsApp Web |
| `zod` | ^4 | Validación de esquemas para herramientas |
| `dotenv` | ^17 | Carga de variables de entorno |
| `qrcode` | ^1.5 | Generación de QR para conectar WhatsApp |
| `pino` | ^10 | Logger de alta performance |
| `rxjs` | ^7 | Programación reactiva (requerido por NestJS) |

---

## Scripts disponibles

```bash
npm run start:dev    # Desarrollo con watch
npm run start:prod   # Producción
npm run build        # Compilar TypeScript → dist/
npm run lint         # Verificar y corregir errores de ESLint
npm run format       # Formatear código con Prettier
npm run test         # Tests unitarios
npm run test:e2e     # Tests end-to-end
npm run test:cov     # Cobertura de tests
```

---

## Verificar que todo funciona

Una vez corriendo el proyecto, podés hacer una prueba rápida desde la terminal:

```bash
curl -X POST http://localhost:3000/agent/run \
  -H "Content-Type: application/json" \
  -d "{\"query\": \"cuanto es 5 + 3\"}"
```

O desde REST Client en VS Code creando un archivo `test.http`:

```http
POST http://localhost:3000/agent/run
Content-Type: application/json

{
  "query": "cuanto es 5 + 3"
}
```

---

Para documentación detallada de la arquitectura de agentes ver [AGENT_README.md](AGENT_README.md).
```

Para documentación detallada de cada subagente ver [AGENT_README.md](AGENT_README.md).
