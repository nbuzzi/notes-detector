using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace NotasEnVivo;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--probe") { Probe(args[1]); return; }
        if (args.Length == 2 && args[0] == "--levels") { Levels(args[1]); return; }
        ApplicationConfiguration.Initialize();
        // --shot captura la ventana en modo demo; --shot-live, con la fuente de audio real.
        var shot = args.Length == 2 && args[0] is "--shot" or "--shot-live" ? args[1] : null;
        Application.Run(new MainForm(shot, shot != null && args[0] == "--shot"));
    }

    // Diagnóstico: nivel que llega por cada dispositivo (no guarda audio).
    private static void Levels(string reportPath)
    {
        var tasks = Wasapi.ListDevices().Select(d => Task.Run(() =>
        {
            float peak = 0;
            try
            {
                using var cts = new CancellationTokenSource(2500);
                Wasapi.Capture(d, b => { foreach (var v in b) peak = Math.Max(peak, Math.Abs(v)); }, cts.Token);
            }
            catch (Exception e) { return $"error   {d.Name}: {e.Message}"; }
            return $"{peak:F4} {(d.IsOutput ? "salida " : "entrada")} {(d.IsDefault ? "*" : " ")} {d.Name}";
        })).ToArray();
        Task.WaitAll(tasks);
        File.WriteAllLines(reportPath, tasks.Select(t => t.Result).OrderByDescending(x => x));
    }

    // Diagnóstico: lista dispositivos y capta la salida predeterminada mientras suena un La suave.
    private static void Probe(string reportPath)
    {
        var report = new List<string>();
        try
        {
            var devices = Wasapi.ListDevices();
            foreach (var d in devices)
                report.Add($"{(d.IsOutput ? "salida " : "entrada")} {(d.IsDefault ? "*" : " ")} {d.Name}");
            var output = devices.First(d => d.IsOutput && d.IsDefault);
            // Mide la energía en 440 Hz antes y durante el tono, para separarlo de lo que ya suene.
            void Measure(string label)
            {
                var samples = new List<float>();
                using var cts = new CancellationTokenSource(1000);
                Wasapi.Capture(output, samples.AddRange, cts.Token);
                double best = 0;
                for (var start = 0; start + 4800 <= samples.Count; start += 4800)
                {
                    double re = 0, im = 0;
                    for (var i = 0; i < 4800; i++)
                    {
                        var a = 2 * Math.PI * 440 * i / Wasapi.SampleRate;
                        re += samples[start + i] * Math.Cos(a);
                        im += samples[start + i] * Math.Sin(a);
                    }
                    best = Math.Max(best, 2 * Math.Sqrt(re * re + im * im) / 4800);
                }
                var peak = samples.Count > 0 ? samples.Max(Math.Abs) : 0;
                report.Add($"loopback {label}: {samples.Count} muestras, pico {peak:F4}, amplitud en 440 Hz {best:F4}");
            }
            Measure("sin tono");
            using var tone = new System.Media.SoundPlayer(Tone(440, 1.5, 0.05));
            tone.Play();
            Measure("con tono");
            // Solo comprueba que la entrada predeterminada abre; no guarda audio.
            var input = devices.FirstOrDefault(d => !d.IsOutput && d.IsDefault);
            if (input != null)
            {
                var count = 0;
                using var shortCts = new CancellationTokenSource(400);
                Wasapi.Capture(input, b => count += b.Length, shortCts.Token);
                report.Add($"entrada predeterminada: {count} muestras recibidas");
            }
        }
        catch (Exception e) { report.Add("ERROR " + e); }
        File.WriteAllLines(reportPath, report);
    }

    private static MemoryStream Tone(double freq, double seconds, double amp)
    {
        var n = (int)(Wasapi.SampleRate * seconds);
        var ms = new MemoryStream();
        var w = new BinaryWriter(ms);
        w.Write("RIFF"u8); w.Write(36 + n * 2); w.Write("WAVEfmt "u8); w.Write(16);
        w.Write((short)1); w.Write((short)1); w.Write(Wasapi.SampleRate); w.Write(Wasapi.SampleRate * 2);
        w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(n * 2);
        for (var i = 0; i < n; i++)
            w.Write((short)(Math.Sin(2 * Math.PI * freq * i / Wasapi.SampleRate) * amp * short.MaxValue));
        ms.Position = 0;
        return ms;
    }
}

internal class MainForm : Form
{
    private readonly WebView2 web = new() { Dock = DockStyle.Fill };
    private readonly string shotPath;
    private CancellationTokenSource capture;
    private List<AudioDevice> devices = new();

    private readonly bool demo;

    public MainForm(string shot, bool demoMode)
    {
        shotPath = shot;
        demo = demoMode;
        Text = "Notas en vivo";
        ClientSize = new Size(1200, 800);
        MinimumSize = new Size(900, 640);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(13, 15, 28);
        web.DefaultBackgroundColor = BackColor;
        Controls.Add(web);
        Load += async (_, _) => await InitAsync();
        FormClosing += (_, _) => StopCapture();
    }

    private async Task InitAsync()
    {
        try
        {
            var data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NotasEnVivo");
            var env = await CoreWebView2Environment.CreateAsync(null, data);
            await web.EnsureCoreWebView2Async(env);
        }
        catch (Exception e)
        {
            MessageBox.Show("No se pudo iniciar WebView2:\n" + e.Message, Text);
            Close();
            return;
        }
        var core = web.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping("app.local", Path.Combine(AppContext.BaseDirectory, "ui"),
            CoreWebView2HostResourceAccessKind.Allow);
        core.WebMessageReceived += OnMessage;
        core.Navigate("https://app.local/index.html" + (demo ? "?demo" : ""));
        if (shotPath != null)
        {
            await Task.Delay(4500);
            await using (var file = File.Create(shotPath))
                await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
            Close();
        }
    }

    private void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        using var doc = JsonDocument.Parse(e.WebMessageAsJson);
        var type = doc.RootElement.GetProperty("type").GetString();
        if (type == "list") SendDevices();
        else if (type == "stop") StopCapture();
        else if (type == "start") StartCapture(doc.RootElement.GetProperty("id").GetString());
    }

    private void SendDevices()
    {
        try
        {
            devices = Wasapi.ListDevices();
            Post(new { type = "devices", devices = devices.Select(d => new { id = d.Id, name = d.Name, output = d.IsOutput, def = d.IsDefault }) });
        }
        catch (Exception e) { Post(new { type = "error", message = e.Message }); }
    }

    private void StartCapture(string id)
    {
        StopCapture();
        var device = devices.FirstOrDefault(d => d.Id == id);
        if (device == null) return;
        var cts = capture = new CancellationTokenSource();
        new Thread(() =>
        {
            try
            {
                Wasapi.Capture(device, block =>
                {
                    var bytes = new byte[block.Length * 4];
                    Buffer.BlockCopy(block, 0, bytes, 0, bytes.Length);
                    OnUi(cts, new { type = "audio", id, rate = Wasapi.SampleRate, data = Convert.ToBase64String(bytes) });
                }, cts.Token);
            }
            catch (Exception e)
            {
                OnUi(cts, new { type = "error", message = $"No se pudo captar «{device.Name}»: {e.Message}" });
            }
        }) { IsBackground = true }.Start();
    }

    private void OnUi(CancellationTokenSource cts, object message)
    {
        if (cts.IsCancellationRequested || IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(() => { if (!cts.IsCancellationRequested) Post(message); }); }
        catch (InvalidOperationException) { /* la ventana se está cerrando */ }
    }

    private void StopCapture() => capture?.Cancel();

    private void Post(object message) => web.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(message));
}
