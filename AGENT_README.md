# Arquitectura de Agentes IA

## Estructura de archivos

```
src/agent/
├── agent.controller.ts          ← Punto de entrada HTTP (POST /agent/run)
├── agent.module.ts              ← Registro de todos los servicios en NestJS
├── agent.service.ts             ← ORQUESTADOR principal
├── sales-pokemon.subagent.service.ts  ← Subagente de ventas Pokemon
└── weather.subagent.service.ts        ← Subagente de clima
```

---

## Diagrama general

```
HTTP POST /agent/run  { query: "..." }
           │
           ▼
   AgentController
           │
           ▼
   AgentService  ← ORQUESTADOR
   (Gemini 2.5 Flash, temperature: 0)
           │
           ├── ¿sumar números?          → calculatorTool (local, sin API)
           │
           ├── ¿preguntan por Pokemon?  → SalesPokemonSubagentService
           │                                      │
           │                            (Gemini 2.5 Flash, temperature: 0.4)
           │                                      │
           │                            Tool 1: consultar_pokeapi → pokeapi.co
           │                            Tool 2: consultar_precio_backend → tu backend
           │
           └── ¿preguntan por clima?    → WeatherSubagentService
                                                  │
                                        (Gemini 2.5 Flash, temperature: 0)
                                                  │
                                        Tool 1: buscar_coordenadas → geocoding Open Meteo
                                        Tool 2: consultar_clima    → forecast Open Meteo
```

---

## Variables de entorno

| Variable | Descripción |
|---|---|
| `AGENT_ORCHESTRATOR_API_KEY` | API key de Google para el orquestador (prioritaria) |
| `AGENT_PRODUCTS_API_KEY` | API key para los subagentes (costos separados) |
| `GOOGLE_API_KEY` | Fallback genérico si no hay keys específicas |
| `BACKEND_URL` | URL de tu backend propio (default: `http://localhost:3000`) |

Si ninguna key está configurada, la app levanta igual pero responde con mensajes de fallback sin IA.

---

## 1. Orquestador — `AgentService`

**Archivo:** `src/agent/agent.service.ts`

**Modelo:** Gemini 2.5 Flash, temperature: `0` (respuestas consistentes y predecibles)

**Responsabilidad:** Recibe la consulta del usuario y decide a qué herramienta o subagente delegar. **No ejecuta lógica de negocio directamente**, solo enruta.

### Herramientas registradas

| Herramienta | Cuándo la usa el LLM | Qué hace |
|---|---|---|
| `sumar_numeros` | El usuario quiere sumar dos números | Calcula localmente, sin API |
| `consultar_pokemon_ventas` | El usuario pregunta por un Pokemon | Delega a `SalesPokemonSubagentService` |
| `consultar_clima` | El usuario pregunta por clima/temperatura de un lugar | Delega a `WeatherSubagentService` |

### Flujo interno del orquestador

```
1. Recibe userQuery
2. Construye systemPrompt con reglas de enrutamiento
3. Llama a Gemini con bindTools([calculatorTool, pokemonSalesTool, weatherTool])
4. ¿Gemini devolvió tool_calls?
   SÍ → ejecuta la herramienta correspondiente → retorna resultado
   NO → retorna el texto directamente como respuesta final
```

### Cómo agregar una nueva herramienta al orquestador

```typescript
// 1. Crear la herramienta
const miTool = tool(
  async ({ param }) => { return 'resultado'; },
  {
    name: 'nombre_unico',
    description: 'Cuándo debe usarla el LLM (sé específico)',
    schema: z.object({ param: z.string().describe('qué es este param') }),
  }
);

// 2. Registrarla en bindTools
const modelWithTools = this.model.bindTools([calculatorTool, pokemonSalesTool, weatherTool, miTool]);

// 3. Manejar la respuesta
if (firstToolCall.name === 'nombre_unico') {
  return await miTool.invoke(firstToolCall.args);
}

// 4. Actualizar el systemPrompt para que el LLM sepa cuándo usarla
```

---

## 2. Subagente de ventas Pokemon — `SalesPokemonSubagentService`

**Archivo:** `src/agent/sales-pokemon.subagent.service.ts`

**Modelo:** Gemini 2.5 Flash, temperature: `0.4` (algo de creatividad para pitches naturales)

**Responsabilidad:** Dado el nombre de un Pokemon, obtiene sus datos técnicos y de precio, y genera un pitch de ventas estructurado.

### Herramientas internas

| Herramienta | API | Qué retorna |
|---|---|---|
| `consultar_pokeapi` | `https://pokeapi.co/api/v2/pokemon/{nombre}` | Nombre, tipos, HP, ataque, defensa, velocidad |
| `consultar_precio_backend` | `{BACKEND_URL}/productos/precio/{nombre}` | Precio y stock del sistema propio |

### Flujo agéntico (bucle hasta 5 iteraciones)

```
Entrada: pokemonName = "pikachu"
         │
         ▼
[Iteración 1] LLM recibe: "Genera pitch para pikachu"
              LLM decide: necesito stats → tool_call: consultar_pokeapi("pikachu")
              Tu código ejecuta: fetch pokeapi.co/api/v2/pokemon/pikachu
              Resultado: "HP:35, Ataque:55, Tipos: electric"
              → agrega a messages[]
         │
         ▼
[Iteración 2] LLM recibe: todo lo anterior + stats de pokeapi
              LLM decide: necesito precio → tool_call: consultar_precio_backend("pikachu")
              Tu código ejecuta: fetch {BACKEND_URL}/productos/precio/pikachu
              Resultado: "Precio: $500, Stock: 12 unidades"
              → agrega a messages[]
         │
         ▼
[Iteración 3] LLM recibe: todo lo anterior + stats + precio
              LLM decide: tengo todo → genera texto final (sin tool_calls)
              → extractText() → retorna pitch al orquestador
```

### Estructura del pitch de salida

El systemPrompt le indica al LLM que incluya siempre:
1. Perfil del cliente ideal
2. Propuesta de valor
3. Objeción y respuesta
4. Cierre con pregunta final

### Fallback sin API key

Si no hay API key de Google, retorna los datos técnicos del Pokemon en texto plano sin análisis de IA.

---

## 3. Subagente de clima — `WeatherSubagentService`

**Archivo:** `src/agent/weather.subagent.service.ts`

**Modelo:** Gemini 2.5 Flash, temperature: `0` (datos exactos, sin creatividad)

**Responsabilidad:** Dado el nombre de una ciudad o país, obtiene las coordenadas y luego el clima actual.

**APIs usadas:** Open Meteo — completamente gratuitas, sin API key requerida.

### Herramientas internas

| Herramienta | API | Qué retorna |
|---|---|---|
| `buscar_coordenadas` | `https://geocoding-api.open-meteo.com/v1/search` | Latitud, longitud, zona horaria, nombre oficial |
| `consultar_clima` | `https://api.open-meteo.com/v1/forecast` | Temperatura, sensación térmica, humedad, viento, estado del cielo |

### Flujo agéntico (bucle hasta 5 iteraciones)

```
Entrada: lugar = "Medellín"
         │
         ▼
[Iteración 1] LLM recibe: "Dame el clima de Medellín"
              LLM decide: necesito coordenadas → tool_call: buscar_coordenadas("Medellín")
              Tu código ejecuta: fetch geocoding-api.open-meteo.com
              Resultado: { latitud: 6.25, longitud: -75.56, zona_horaria: "America/Bogota" }
              → agrega a messages[]
         │
         ▼
[Iteración 2] LLM recibe: todo lo anterior + coordenadas
              LLM decide: necesito clima → tool_call: consultar_clima(6.25, -75.56, "America/Bogota")
              Tu código ejecuta: fetch api.open-meteo.com/v1/forecast
              Resultado: { temperatura: "22°C", humedad: "80%", viento: "15 km/h", estado: "Nublado" }
              → agrega a messages[]
         │
         ▼
[Iteración 3] LLM recibe: todo lo anterior + datos del clima
              LLM decide: tengo todo → genera resumen en español (sin tool_calls)
              → extractText() → retorna reporte al orquestador
```

### Datos que entrega en el reporte final

- Temperatura actual en °C
- Sensación térmica en °C
- Humedad relativa en %
- Velocidad del viento en km/h
- Estado del cielo (despejado, nublado, lluvia, tormenta, etc.)

### Códigos de clima WMO

Usa el estándar internacional WMO (World Meteorological Organization). La función `mapearCodigoClima()` al final del archivo los traduce a español legible.

---

## Patrón de bucle agéntico (ambos subagentes)

Ambos subagentes usan el mismo patrón de bucle que permite múltiples llamadas a herramientas en secuencia:

```typescript
const messages = [systemPrompt, humanPrompt];

for (let i = 0; i < 5; i++) {          // máximo 5 vueltas (evita bucles infinitos)
  const result = await model.invoke(messages);
  messages.push(result);               // el historial crece en cada vuelta

  if (!result.tool_calls?.length) {    // ← condición de salida: LLM respondió texto final
    return extractText(result);
  }

  for (const toolCall of result.tool_calls) {   // ejecuta cada herramienta pedida
    const output = await toolFn.invoke(toolCall.args);
    messages.push(new ToolMessage({ content: output, tool_call_id: toolCall.id }));
  }
}
```

**Clave:** `messages[]` crece con cada vuelta. El LLM siempre ve toda la conversación anterior (historial + resultados de herramientas), por eso puede encadenar llamadas de forma coherente.

---

## Cómo agregar un nuevo subagente

1. Crear `src/agent/mi-dominio.subagent.service.ts` siguiendo la misma estructura
2. Registrarlo en `agent.module.ts` dentro de `providers: [...]`
3. Inyectarlo en el constructor de `AgentService`
4. Crear un `tool()` en `AgentService.run()` que llame al método del subagente
5. Agregarlo a `bindTools([..., miNuevaTool])`
6. Agregar el `if (firstToolCall.name === 'mi_tool')` para ejecutarlo
7. Actualizar el `systemPrompt` del orquestador para describir cuándo usarlo
