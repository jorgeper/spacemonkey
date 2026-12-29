// A terminal of the strict kind, for Windows: all that is started in it is in a job object that nothing may
// leave, and that Windows ends when this process does. Runs what its arguments say in it, and stays.
import { dlopen, FFIType, ptr } from "bun:ffi";

const { symbols: windows } = dlopen("kernel32.dll", {
  CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
  SetInformationJobObject: { args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  GetCurrentProcess: { args: [], returns: FFIType.u64 },
  AssignProcessToJobObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.i32 },
});
const job = windows.CreateJobObjectW(null, null);
// JOBOBJECT_EXTENDED_LIMIT_INFORMATION, with its LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE alone.
const limits = new Uint8Array(144);
new DataView(limits.buffer).setUint32(16, 0x2000, true);
if (windows.SetInformationJobObject(job, 9, ptr(limits), limits.length) === 0) throw new Error("No limits.");
if (windows.AssignProcessToJobObject(job, windows.GetCurrentProcess()) === 0) throw new Error("Not in the job.");

Bun.spawn(process.argv.slice(2), { stdin: "ignore", stdout: "inherit", stderr: "inherit", windowsHide: true });
setTimeout(() => process.exit(0), 60_000);
