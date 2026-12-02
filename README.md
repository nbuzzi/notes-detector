# Notas en vivo

App de Windows para practicar guitarra y bajo: escucha el audio y muestra en vivo las notas y acordes.

- Captura cualquier **entrada** (micrófono, interfaz) o **salida** (lo que suena en la PC) con WASAPI.
- Guitarra, bajo de 4 y de 5 cuerdas.
- En bajo muestra la cuerda y el traste probables, y puede seguir la línea de bajo de un tema ("Detectar → Seguir el bajo de un tema").
- Cifrado americano (por defecto, con sostenidos) o Do Re Mi, con sostenidos o bemoles.
- **Modo reto** (🎯): pide una nota, la tocás y cuenta aciertos, racha y tiempo de respuesta; se puede limitar a una cuerda.
- Nota o acorde en grande, afinador, rueda de 12 notas, historial, diapasón y animaciones.

## Requisitos

- Windows 10 u 11
- [.NET 9 SDK](https://dotnet.microsoft.com/download)
- WebView2 Runtime (viene con Windows 11)

## Ejecutar

```powershell
dotnet run --project app -c Release
```

El ejecutable queda en `app/bin/Release/net9.0-windows/NotasEnVivo.exe`.

## Pruebas

Detección con señales sintéticas (requiere Node.js):

```powershell
node test.js
node bench-bass.js
```

Diagnóstico de audio: lista los dispositivos y prueba la captura. Reproduce un tono suave por la salida predeterminada.

```powershell
app\bin\Release\net9.0-windows\NotasEnVivo.exe --probe informe.txt
```

Si no detecta nada, este comando muestra qué dispositivos están recibiendo sonido:

```powershell
app\bin\Release\net9.0-windows\NotasEnVivo.exe --levels niveles.txt
```

## Estructura

| Archivo | Contenido |
|---|---|
| `dsp.js` | Detección de notas (McLeod Pitch Method) y acordes (croma + plantillas) |
| `app/Wasapi.cs` | Captura de audio sin dependencias externas |
| `app/Program.cs` | Ventana y puente con la interfaz |
| `app/ui/` | Interfaz |

## Limitaciones

Funciona mejor con un instrumento solo y limpio. Con mucha distorsión o una banda completa, los acordes son orientativos.
