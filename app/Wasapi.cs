// Captura WASAPI (modo compartido) sin dependencias: entradas y, vía loopback, salidas.
using System.Runtime.InteropServices;

namespace NotasEnVivo;

public record AudioDevice(string Id, string Name, bool IsOutput, bool IsDefault);

public static class Wasapi
{
    public const int SampleRate = 48000;

    public static List<AudioDevice> ListDevices()
    {
        var list = new List<AudioDevice>();
        var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        foreach (var flow in new[] { 1, 0 }) // 1 = captura, 0 = reproducción
        {
            string def = null;
            if (en.GetDefaultAudioEndpoint(flow, 0, out var d) == 0) d.GetId(out def);
            Check(en.EnumAudioEndpoints(flow, 1 /* activos */, out var col));
            col.GetCount(out var count);
            for (var i = 0; i < count; i++)
            {
                col.Item(i, out var dev);
                dev.GetId(out var id);
                list.Add(new AudioDevice(id, FriendlyName(dev), flow == 0, id == def));
            }
        }
        return list;
    }

    private static string FriendlyName(IMMDevice dev)
    {
        dev.OpenPropertyStore(0, out var store);
        var key = new PropertyKey { Fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), Pid = 14 };
        store.GetValue(ref key, out var value);
        var name = value.Type == 31 ? Marshal.PtrToStringUni(value.Pointer) : null;
        PropVariantClear(ref value);
        return name ?? "Dispositivo de audio";
    }

    // Bloquea hasta que se cancele; entrega bloques mono float a 48 kHz.
    public static void Capture(AudioDevice device, Action<float[]> onData, CancellationToken stop)
    {
        var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        Check(en.GetDevice(device.Id, out var dev));
        var iidClient = typeof(IAudioClient).GUID;
        Check(dev.Activate(ref iidClient, 23, IntPtr.Zero, out var obj));
        var client = (IAudioClient)obj;

        var format = new WaveFormat
        {
            Tag = 3, Channels = 1, Rate = SampleRate, BytesPerSec = SampleRate * 4,
            BlockAlign = 4, Bits = 32, Extra = 0,
        };
        // Conversión automática a nuestro formato; loopback para salidas.
        var flags = 0x80000000u | 0x08000000u | (device.IsOutput ? 0x00020000u : 0u);
        var session = Guid.Empty;
        Check(client.Initialize(0, flags, 2_000_000, 0, ref format, ref session));
        var iidCapture = typeof(IAudioCaptureClient).GUID;
        Check(client.GetService(ref iidCapture, out var service));
        var capture = (IAudioCaptureClient)service;

        var pending = new List<float>(4096);
        Check(client.Start());
        try
        {
            while (!stop.IsCancellationRequested)
            {
                Thread.Sleep(10);
                Check(capture.GetNextPacketSize(out var frames));
                while (frames > 0)
                {
                    Check(capture.GetBuffer(out var data, out var got, out var bufferFlags, out _, out _));
                    var block = new float[got];
                    if ((bufferFlags & 2) == 0) Marshal.Copy(data, block, 0, got); // 2 = silencio
                    capture.ReleaseBuffer(got);
                    pending.AddRange(block);
                    Check(capture.GetNextPacketSize(out frames));
                }
                if (pending.Count >= 1024)
                {
                    onData(pending.ToArray());
                    pending.Clear();
                }
            }
        }
        finally { client.Stop(); }
    }

    private static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }

    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PropVariant v);
}

[StructLayout(LayoutKind.Sequential, Pack = 2)]
internal struct WaveFormat
{
    public short Tag, Channels;
    public int Rate, BytesPerSec;
    public short BlockAlign, Bits, Extra;
}

[StructLayout(LayoutKind.Sequential)]
internal struct PropertyKey { public Guid Fmtid; public int Pid; }

[StructLayout(LayoutKind.Sequential)]
internal struct PropVariant { public ushort Type, R1, R2, R3; public IntPtr Pointer, Pointer2; }

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
internal class MMDeviceEnumerator { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDeviceCollection
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object obj);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore store);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}

[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IPropertyStore
{
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetAt(int index, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
}

[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioClient
{
    [PreserveSig] int Initialize(int shareMode, uint flags, long bufferDuration, long periodicity, ref WaveFormat format, ref Guid session);
    [PreserveSig] int GetBufferSize(out int frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out int frames);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
}

[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IAudioCaptureClient
{
    [PreserveSig] int GetBuffer(out IntPtr data, out int frames, out uint flags, out long devicePosition, out long qpcPosition);
    [PreserveSig] int ReleaseBuffer(int frames);
    [PreserveSig] int GetNextPacketSize(out int frames);
}
