<div align="center">

<img src="assets/icon.png" alt="Logo de Quartz" width="132" />

# QuartzPlayer

**Reproductor de música Hi-Res para Android con motor DSP nativo, mezcla inteligente con IA en Rust y experiencia visual cinematográfica.**

[![Versión](https://img.shields.io/badge/Versión-1.0.9-F08A24?style=for-the-badge&logo=android&logoColor=white)](https://github.com/YizusCZ/QuartzPlayer/releases)
[![Estrellas en GitHub](https://img.shields.io/github/stars/YizusCZ/QuartzPlayer?style=for-the-badge&logo=github&color=D9B45A&label=Estrellas)](https://github.com/YizusCZ/QuartzPlayer/stargazers)
[![Último commit](https://img.shields.io/github/last-commit/YizusCZ/QuartzPlayer?style=for-the-badge&logo=git&color=4E9BFF&label=Último%20Commit)](https://github.com/YizusCZ/QuartzPlayer/commits/main)
[![Licencia](https://img.shields.io/badge/Licencia-Propietaria%20(Código%20Visible)-E5484D?style=for-the-badge&logo=bookstack&logoColor=white)](LICENSE)

<br />

*Tu biblioteca Hi-Res sin pérdida (`FLAC`, `ALAC`, `WAV`, `AIFF`) unificada con streaming, efectos de audio en tiempo real sobre ExoPlayer, separación en stems en Rust, 11 modos visuales acelerados por GPU y salas sociales sincronizadas.*

</div>

---

## Estado actual del proyecto

> **Versión actual:** `v1.0.9` · **Plataforma principal:** Android (`arm64-v8a`, módulos nativos Kotlin + Rust + ONNX Runtime; soporte base iOS vía Expo CNG) · **Privacidad:** 100 % local, sin cuentas, sin anuncios ni rastreadores.

**Qué incluye esta generación:**
- **Arquitectura híbrida JavaScript + Kotlin + Rust:** UI declarativa a 60/120 fps sobre React Native / Skia / Reanimated combinada con procesamiento digital de audio nativo en **ExoPlayer** y bibliotecas compiladas en **Rust (`aarch64`)** para análisis binario de etiquetas y mezclas inteligentes con IA local.
- **Identidad visual cinematográfica en 3 estilos:** **Mise** (predeterminado: cada pantalla se proyecta sobre la carátula difuminada en sala oscura), **Liquid Glass** (paneles translúcidos con alto contraste y legibilidad) y **Clásico** (negro sólido).
- **Navegación fluida de 5 destinos:** **Inicio**, **Novedades**, **Biblioteca**, **Buscar** (unificado entre *YouTube Music* y *Tu biblioteca*) y **Salas**, con mini reproductor acoplado y tours guiados interactivos en cada pantalla.

---

## Stack de tecnologías

<p align="center">
  <img src="https://img.shields.io/badge/React_Native-0.86-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React Native" />
  <img src="https://img.shields.io/badge/Expo_SDK-57-000020?style=for-the-badge&logo=expo&logoColor=white" alt="Expo" />
  <img src="https://img.shields.io/badge/TypeScript-6.0-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Rust-Native_JNI-DEA584?style=for-the-badge&logo=rust&logoColor=black" alt="Rust" />
  <img src="https://img.shields.io/badge/Kotlin-Android_Modules-7F52FF?style=for-the-badge&logo=kotlin&logoColor=white" alt="Kotlin" />
  <img src="https://img.shields.io/badge/ONNX_Runtime-4_Stems_AI-005CED?style=for-the-badge&logo=onnx&logoColor=white" alt="ONNX Runtime" />
  <img src="https://img.shields.io/badge/Skia_2D-GPU_Canvas-FF6B5B?style=for-the-badge&logo=googlechrome&logoColor=white" alt="React Native Skia" />
  <img src="https://img.shields.io/badge/Reanimated_4-120fps_UI-9B7BFF?style=for-the-badge&logo=framer&logoColor=white" alt="Reanimated" />
  <img src="https://img.shields.io/badge/ExoPlayer-Hi--Res_Audio-3DDC84?style=for-the-badge&logo=android&logoColor=black" alt="ExoPlayer" />
  <img src="https://img.shields.io/badge/Zustand-Persisted_State-443E38?style=for-the-badge&logo=reactquery&logoColor=white" alt="Zustand" />
  <img src="https://img.shields.io/badge/Supabase-Realtime_Jam-3ECF8E?style=for-the-badge&logo=supabase&logoColor=black" alt="Supabase Realtime" />
  <img src="https://img.shields.io/badge/Discord-Rich_Presence-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord" />
</p>

| Capa | Tecnologías clave | Responsabilidad |
| --- | --- | --- |
| **UI & Navegación** | Expo SDK 57, Expo Router, React 19, Reanimated 4, Gesture Handler, Worklets | Navegación nativa, gestos en hilo UI y animaciones a 120 fps |
| **Gráficos en GPU** | `@shopify/react-native-skia`, Expo Image, Expo Video, Expo Linear Gradient | Cassette físico, curva EQ interactiva, espectro FFT, postales PNG, vídeo Canvas |
| **Motor de Audio & DSP** | `expo-audio` (parcheado), Media3 ExoPlayer (`audio-dsp`, `audio-route`) | Decodificación Hi-Res sin transcodificar, EQ de 10 bandas, FX y ruta DAC/BT |
| **Núcleo Nativo en Rust** | `quartz-core` & `quartz-stems` (`ort`/ONNX, `rubato`, `rustfft`, `symphonia`, `jni`) | Lectura paralela de tags, separación en 4 stems, beat-tracking y mezcla WSOLA |
| **Streaming & Catálogo** | `youtube` (NewPipeExtractor), API interna YTM, Apple Music/iTunes, Wikipedia, LRCLIB, Jamendo, Internet Archive | Streaming, búsqueda unificada, letras sincronizadas, Canvas, fichas editoriales y música libre |
| **Tiempo Real & Integraciones** | Supabase Realtime, Discord Social SDK, `app-update`, `expo-sharing` | Salas Jam, minijuegos multijugador, Discord Rich Presence, actualización in-app |

---

## Funcionalidades y capturas de pantalla

### 1. Inicio, Novedades, Biblioteca y Búsqueda unificada

- **Inicio (`/`)**: Carrusel de *Escuchado recientemente* (combinando archivos locales y streaming) junto al feed personalizado *Para ti*, *Mixes* y chips de estado de ánimo (*Relax*, *Triste*, *Dormir*, *Energía*).
- **Novedades (`/novedades`)**: Estrenos recientes de los artistas que ya escuchas en tu biblioteca, lanzamientos en tu región, listas de éxitos y vídeos musicales.
- **Biblioteca (`/biblioteca`)**: Organización instantánea por **Canciones**, **Álbumes** (con insignia cuando tienen portada animada), **Artistas**, **Listas** (con carátula de cassette/CD o foto propia), **Géneros**, **Carpetas**, **Hi-Res**, **Favoritas** y **Dedicatorias**. Permite importar archivos locales o importar listas desde otras apps.
- **Búsqueda unificada (`/search`)**: Barra fija superior con autocompletado y pestañas **`YOUTUBE MUSIC` | `TU BIBLIOTECA`** junto a filtros rápidos (*Todo*, *Canciones*, *Artistas*, *Álbumes*, *Listas*).
- **Perfiles cinematográficos de Artista y Álbum (`/songs`)**: Cabecera continua con foto editorial o vídeo en bucle, paleta atmosférica extraída automáticamente y fusión suave hacia *Canciones más escuchadas* y discografía.

<table>
  <tr>
    <td align="center" width="20%">
      <img src="docs/screenshots/01-inicio.png" alt="Inicio" /><br />
      <sub><b>Inicio y Para ti</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/03-novedades.png" alt="Novedades" /><br />
      <sub><b>Novedades</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/02-biblioteca.png" alt="Biblioteca" /><br />
      <sub><b>Biblioteca local</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/04-busqueda.png" alt="Búsqueda unificada" /><br />
      <sub><b>Búsqueda unificada</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/08-artista.png" alt="Perfil de artista" /><br />
      <sub><b>Perfil de artista</b></sub>
    </td>
  </tr>
</table>

---

### 2. Reproductor Hi-Res y 11 modos visuales en GPU

El reproductor (`/player`) adapta su escenario en tiempo real y ofrece barra de salida de audio en vivo (Bluetooth, códec, DAC USB y frecuencia de muestreo), corazón de favoritos, calidad técnica por pista y fila de reproducción arrastrable (`/queue`).

- **Carátula** (cuadrada, redondeada o circular) con soporte automático de **portadas animadas** de álbum cuando están disponibles y **Modo Fiesta** reactivo al ritmo.
- **Canvas cinematográfico**: Reproduce bucles de **15 segundos** extraídos automáticamente del videoclip o visualizador oficial en su segmento **más visto** (*Most Replayed*), o del vídeo animado del álbum como respaldo, con **letra flotante en vivo**, gradaciones visuales (*Cine, Noir, Vintage, Dream, Scope*), selector manual del tramo (`CanvasMomentPicker`) y caché offline.
- **Cassette interactivo (Skia)**: Carretes con física real de cinta ($\omega = v / r$), 12 estilos integrados (*Magenta, Sunset, Metal, Crystal, Noir, Vaporwave, Jade, Retro 70s, Océano, Sakura, Neón lima, Chrome*), cambio de cara A/B con doble toque, bobinado por arrastre lateral, **modo bolsillo** y **pantalla siempre activa (AOD)**.
- **Crea tu cassette (`/cassette-maker`)**: Estudio visual para diseñar carcasas (sólidas o translúcidas Type I), etiquetas, degradados y **stickers personalizados** (formas vectoriales o tus propias fotos).
- **Letras Karaoke**: Sincronización palabra por palabra / línea a línea (metadatos locales, LRCLIB o YouTube Music).
- **Visualizadores FFT y analógicos**: **Barras**, **LED Hi-Fi**, **Espejo**, **Radial**, **VU analógico** (agujas L/R con balística real) y **Osciloscopio** (goniómetro estéreo + forma de onda) con 7 paletas incluyendo **Portada**.
- **Fichas editoriales integradas**: Accesos directos a *Sobre el artista*, *Sobre la canción* y *Datos curiosos de esta canción*.

<table>
  <tr>
    <td align="center" width="20%">
      <img src="docs/screenshots/05-player-caratula.png" alt="Reproductor Carátula" /><br />
      <sub><b>Carátula y Ruta Audio</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/06-player-canvas.png" alt="Reproductor Canvas" /><br />
      <sub><b>Canvas + Letra en vivo</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/07-player-cassette.png" alt="Visualizador Cassette" /><br />
      <sub><b>Cassette Skia (Lado A/B)</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/07b-player-letras.png" alt="Letras Karaoke" /><br />
      <sub><b>Letras sincronizadas</b></sub>
    </td>
    <td align="center" width="20%">
      <img src="docs/screenshots/07c-player-espectro.png" alt="Espectro FFT" /><br />
      <sub><b>Espectro FFT con Peak-Hold</b></sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/14-cassette-maker.png" alt="Crea tu cassette" width="240" /><br />
      <sub><b>Editor «Crea tu cassette» en Skia</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/15-cola.png" alt="Fila de reproducción" width="240" /><br />
      <sub><b>Cola reordenable y acciones rápidas</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/13-ajustes.png" alt="Ajustes" width="240" /><br />
      <sub><b>Estilos (Mise / Liquid Glass / Clásico)</b></sub>
    </td>
  </tr>
</table>

---

### 3. Motor DSP nativo, Ecualizador de 10 bandas y Mezcla IA en Rust

- **Estudio de sonido**:
  - **Tono y velocidad:** *Nightcore* (`1.25×`), *Slowed* (`0.8×`), velocidad variable (`0.75×`–`1.5×`) manteniendo el tono, repetición de tramo **A-B** y temporizador de apagado nativo en segundo plano.
  - **Procesador nativo `AudioDsp` (ExoPlayer):** 7 efectos combinables en tiempo real sin alterar el archivo original — **Reverb**, **Eco**, **Audio 8D**, **Bass boost**, **Lo-Fi** (con crujido de vinilo), **Radio** y **Karaoke** — más 4 mezclas listas (*Slowed + Reverb*, *Lo-fi chill*, *Nightcore 8D*, *En vivo*).
- **Ecualizador gráfico / paramétrico (`/equalizer`)**: 10 bandas (`31 Hz`–`16 kHz`) sobre curva **Skia** táctil, preamplificador, auto-ganancia, balance L/R, nivelador dinámico, 15+ presets integrados y guardado de presets propios.
- **Mezcla inteligente *stem-aware* en Rust (`native/quartz-stems` · Beta):** Analiza el tramo final de la pista saliente y el inicio de la siguiente, separa en **4 stems** (*vocals, drums, bass, other*) mediante **ONNX Runtime** (modelo Spleeter FP16 ejecutado en local), detecta *tempo/downbeats* y presencia vocal (VAD), realiza *resampling* con `rubato`, alinea tiempos con **WSOLA** y renderiza un empalme sin cortes limitado a `-1 dBTP` directo en el pipeline de ExoPlayer.
- **Escáner nativo paralelo en Rust (`native/quartz-core`)**: Parser binario por lotes (`ID3v2`, `FLAC/Vorbis`, `MP4`, `RIFF/AIFF`) fuera del hilo JS, con detección automática y actualización de portadas a resolución 1:1 hasta `1200×1200 px`.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/10-ecualizador.png" alt="Ecualizador 10 bandas" width="250" /><br />
      <sub><b>Ecualizador 10 bandas y Presets</b></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/10b-estudio-efectos.png" alt="Estudio de sonido" width="250" /><br />
      <sub><b>Estudio de sonido, FX, A-B y Sleep</b></sub>
    </td>
  </tr>
</table>

---

### 4. Dedicatorias, Salas Jam + Minijuegos, Música Libre y Discord

- **Dedicatorias (`/dedications`)**: Crea postales musicales en 3 diseños (**Cristal**, **Mixtape** con letra manuscrita y **Vinilo**), añade un mensaje personalizado, cita un verso de la canción y fija tu **minuto exacto** favorito para abrir la canción justo en ese segundo. Exporta y comparte la postal como imagen PNG renderizada en Skia.
- **Salas de escucha compartida (`/jam`)**: Crea o únete por código en tiempo real (Supabase Realtime) con tu apodo y avatar; cola colaborativa, propuestas, votaciones, reacciones, chat y **2 minijuegos integrados**:
  - **Tops**: 5 canciones aleatorias de una categoría que cada jugador ordena en su Top antes de conocer la siguiente; votación final y tarjeta compartible.
  - **Adivina la canción**: 10 rondas de clips de 25 s con desempate por rapidez de respuesta.
- **Música libre (`/discover`)**: Explora y descarga música legal en `FLAC` y audio abierto desde **Jamendo** e **Internet Archive** (*Live Music Archive* / Creative Commons / Dominio público), conservando artista, portada y licencia visible.
- **Discord Rich Presence (`modules/discord-presence`)**: Muestra en tu perfil de Discord qué estás escuchando, la carátula, un badge Twemoji del efecto activo e invitación directa a tu sala Jam.
- **Importación de listas y Auto-actualización**: Importa listas desde enlaces externos (`ImportPlaylistSheet`) y verifica nuevas versiones directamente desde la app (`modules/app-update`).

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/12-dedicatorias.png" alt="Dedicatorias" width="240" /><br />
      <sub><b>Cofre de Dedicatorias</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/09-salas-jam.png" alt="Salas Jam" width="240" /><br />
      <sub><b>Salas de escucha y Minijuegos</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/11-musica-libre.png" alt="Música Libre" width="240" /><br />
      <sub><b>Música Libre (Jamendo FLAC & Archive)</b></sub>
    </td>
  </tr>
</table>

---

## Arquitectura del repositorio

```text
Quartz/
├── src/
│   ├── app/              # Pantallas Expo Router: (tabs)/Inicio·Novedades·Biblioteca,
│   │                     # player, search, jam, dedications, equalizer, discover,
│   │                     # cassette-maker, queue, songs, yt-browse, playlists, settings
│   ├── audio/            # Motor Expo/ExoPlayer, reloj UI, FX, EQ, analizador FFT, stems IA y ruta DAC
│   ├── catalog/          # Descargas de Música Libre y caché local desde YouTube Music
│   ├── components/       # Cassette Skia, 10 visualizadores, Canvas, Dedicatorias, Heroes, TabBar y Tours
│   ├── integrations/     # Discord Rich Presence y sincronización de estado
│   ├── jam/              # Sesiones Supabase Realtime, emparejamiento de catálogo y minijuegos
│   ├── library/          # Escáner de biblioteca, parser binario de metadatos, calidad Hi-Res y selectores
│   ├── lyrics/           # Cargador LRC / palabra por palabra (local + LRCLIB + YTM)
│   ├── media/            # Clips Canvas (Most Replayed), portadas animadas Apple Music y fichas editoriales
│   ├── store/            # Stores persistidos con Zustand (library, player, settings, eq, media, dedications)
│   └── youtube/          # Cliente web YouTube Music, novedades de artistas, radio y recomendaciones
├── modules/              # Módulos nativos Expo (Kotlin / Android):
│   ├── audio-dsp/        # Procesador FX + EQ nativo dentro de ExoPlayer
│   ├── audio-route/      # Inspección de salida de audio, Bluetooth y keep-alive
│   ├── quartz-core/      # Bridge JNI hacia libquartz_core.so (Rust)
│   ├── quartz-stems/     # Bridge JNI hacia libquartz_stems.so (Rust + ONNX) + empalme ExoPlayer
│   ├── youtube/          # Extractor y descargador paralelo con NewPipeExtractor
│   ├── discord-presence/ # Bridge hacia Discord Social SDK
│   └── app-update/       # Comprobación, descarga e instalación de releases
├── native/               # Código fuente Rust (Cargo):
│   ├── quartz-core/      # Parser paralelo de metadatos y portadas
│   └── quartz-stems/     # Separación en 4 stems ONNX + DSP (WSOLA, Rubato, biquads, beat tracking)
├── patches/              # Parches aplicados a expo-audio y expo-video vía patch-package
├── plugins/              # Config plugins de Expo (memoria Gradle y firma release)
└── scripts/              # Compilación Rust NDK (build-rust.sh, build-stems.sh), APK y releases
```

---

## Requisitos y puesta en marcha

Quartz utiliza módulos nativos propios en Kotlin y bibliotecas compiladas en Rust, por lo que **no se ejecuta en Expo Go**: requiere una compilación de desarrollo o *release*.

### Requisitos
- **Node.js 20+** y **npm**
- **Android Studio** con Android SDK y **NDK 27**
- *(Opcional, solo si modificas código Rust)* **Rustup** con target `aarch64-linux-android`
- Dispositivo Android con depuración USB o emulador `arm64-v8a`

### Instalación rápida

```bash
git clone https://github.com/YizusCZ/QuartzPlayer.git
cd QuartzPlayer
npm install            # instala dependencias y aplica parches de patches/
cp .env.example .env   # configura tus variables opcionales
```

### Variables de entorno (`.env`)

| Variable | Uso |
| --- | --- |
| `EXPO_PUBLIC_DISCORD_APP_ID` | ID de tu aplicación en el Discord Developer Portal para Rich Presence |
| `EXPO_PUBLIC_JAMENDO_CLIENT_ID` | Client ID de Jamendo; sin ella, Música libre busca únicamente en Internet Archive |
| `JAMENDO_CLIENT_SECRET` | Opcional para OAuth (sin `EXPO_PUBLIC_` para no incrustarlo en el APK) |
| `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Proyecto Supabase Realtime para salas Jam (canales en tiempo real) |
| `EXPO_PUBLIC_JAM_LINK` | Página de invitación web al pulsar «Unirse a escuchar juntos» en Discord |

> **SDK de Discord (opcional):** Por licencia propietaria no se incluye en el repositorio. Si deseas compilar con Discord Presence activo, coloca `discord_partner_sdk.aar` dentro de `modules/discord-presence/android/libs/`.

### Compilar y ejecutar

```bash
# Build de desarrollo en el teléfono conectado
npx expo run:android

# Build de release (máxima fluidez UI y renderizado)
npx expo run:android --variant release

# Generar APK arm64-v8a
bash scripts/build-test.sh
```

Si modificas los crates en `native/`, recompila los `.so` para Android (incluyendo alineación de páginas de 16 KB):

```bash
rustup target add aarch64-linux-android   # una sola vez
bash scripts/build-rust.sh                # compila quartz-core
bash scripts/build-stems.sh               # compila quartz-stems (ONNX + DSP)
```

---

## Licencia y créditos

**Copyright © 2026 YizusTC (Jesús Rafael Tapia Camargo).** Todos los derechos reservados.  
Licencia propietaria con código visible para consulta y estudio personal. No está permitido copiar, modificar, distribuir ni reutilizar el software sin autorización previa por escrito. Consulta los términos completos en [LICENSE](LICENSE).

- **Letras sincronizadas:** [LRCLIB](https://lrclib.net)
- **Música libre:** [Jamendo](https://www.jamendo.com) e [Internet Archive](https://archive.org)
- **Portadas animadas y catálogos:** Apple Music / iTunes & YouTube Music
- **Iconos de efectos en Discord:** [Twemoji](https://github.com/jdecked/twemoji) (CC-BY 4.0)

<p align="center">
  <img src="assets/images/thanks-cat.png" alt="Gato con audífonos" width="210" /><br />
  <b>Gracias por usar Quartz</b>
</p>
