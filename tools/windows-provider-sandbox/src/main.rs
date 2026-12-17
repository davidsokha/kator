//! Windows AppContainer launcher for Kator's locally signed-in provider CLIs.
//!
//! The server writes a launch specification (executable, argv, scrubbed environment, working
//! directory, explicit ACL grants and an optional named-pipe bridge) and runs this helper. The
//! helper creates a per-sandbox AppContainer profile with Internet client access, grants its
//! package SID only the listed paths, starts the provider inside the AppContainer and a
//! kill-on-close Job Object, bridges the MCP named pipe when requested, and exits with the
//! provider's exit code. It never reads provider credentials. Grants and the AppContainer
//! profile are removed on exit. The server also runs `--cleanup-spec` after every turn, which
//! repeats that cleanup idempotently when a cancelled or timed-out helper was terminated first.

#[cfg(not(windows))]
fn main() {
    eprintln!("kator-provider-sandbox is only available on Windows");
    std::process::exit(2);
}

#[cfg(windows)]
mod imp {
    use serde::Deserialize;
    use std::collections::BTreeMap;
    use std::ffi::c_void;
    use std::fs;
    use std::mem::{size_of, zeroed};
    use std::path::Path;
    use std::ptr::{null, null_mut};
    use std::thread;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE,
        GetLastError, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, LocalFree, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        EXPLICIT_ACCESS_W, GRANT_ACCESS, GetNamedSecurityInfoW, REVOKE_ACCESS, SetEntriesInAclW,
        SetNamedSecurityInfoW, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
    };
    use windows_sys::Win32::Security::Isolation::{
        CreateAppContainerProfile, DeleteAppContainerProfile,
        DeriveAppContainerSidFromAppContainerName,
    };
    use windows_sys::Win32::Security::{
        ACL, DACL_SECURITY_INFORMATION, DeriveCapabilitySidsFromName, FreeSid, GetTokenInformation,
        PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, SECURITY_CAPABILITIES, SID_AND_ATTRIBUTES,
        SUB_CONTAINERS_AND_OBJECTS_INHERIT, TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, FILE_GENERIC_EXECUTE,
        FILE_GENERIC_READ, FILE_GENERIC_WRITE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, ReadFile,
        WriteFile,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows_sys::Win32::System::SystemServices::SE_GROUP_ENABLED;
    use windows_sys::Win32::System::Threading::{
        CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
        CreateEventW, CreateMutexW, CreateProcessW, DeleteProcThreadAttributeList,
        EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess, GetExitCodeProcess,
        InitializeProcThreadAttributeList, OpenProcessToken, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, PROCESS_INFORMATION, ReleaseMutex,
        ResumeThread, STARTF_USESHOWWINDOW, STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess,
        UpdateProcThreadAttribute, WaitForSingleObject,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    const ERROR_SUCCESS: u32 = 0;
    const DELETE_ACCESS: u32 = 0x0001_0000;
    const FILE_DELETE_CHILD: u32 = 0x0000_0040;
    const HRESULT_ALREADY_EXISTS: i32 = 0x8007_00B7u32 as i32;
    const HRESULT_NOT_FOUND: i32 = 0x8007_0002u32 as i32;
    const INTERNET_CLIENT_CAPABILITY: &str = "internetClient";

    #[derive(Debug, Deserialize)]
    struct LaunchSpec {
        app_container: String,
        executable: String,
        #[serde(default)]
        args: Vec<String>,
        cwd: String,
        #[serde(default)]
        env: BTreeMap<String, String>,
        #[serde(default)]
        grants: Vec<GrantSpec>,
        #[serde(default)]
        pipe_bridge: Option<PipeBridgeSpec>,
    }

    #[derive(Debug, Deserialize)]
    struct GrantSpec {
        path: String,
        access: String,
    }

    #[derive(Debug, Deserialize)]
    struct PipeBridgeSpec {
        host_pipe: String,
        container_pipe: String,
    }

    pub fn main() {
        let args: Vec<String> = std::env::args().collect();
        if args.len() != 3 || (args[1] != "--spec" && args[1] != "--cleanup-spec") {
            fail(
                "usage: kator-provider-sandbox --spec <launch-spec.json> | --cleanup-spec <launch-spec.json>",
            );
        }
        let raw = fs::read_to_string(&args[2])
            .unwrap_or_else(|error| fail(&format!("could not read launch specification: {error}")));
        let spec: LaunchSpec = serde_json::from_str(&raw)
            .unwrap_or_else(|error| fail(&format!("invalid launch specification: {error}")));
        if args[1] == "--cleanup-spec" {
            validate_cleanup_spec(&spec);
            if let Err(message) = cleanup_spec(&spec) {
                fail(&message);
            }
            return;
        }
        validate_spec(&spec);
        let exit_code = run(spec).unwrap_or_else(|message| fail(&message));
        std::process::exit(exit_code);
    }

    fn validate_app_container_name(name: &str) {
        // The prefix keeps a malformed specification from deleting another app's profile.
        if !name.starts_with("Kator.")
            || name.len() > 64
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
        {
            fail("invalid AppContainer profile name");
        }
    }

    fn validate_grants(grants: &[GrantSpec]) {
        for grant in grants {
            if grant.path.contains('\0') || !Path::new(&grant.path).is_absolute() {
                fail("grant paths must be absolute without NUL characters");
            }
            if !matches!(grant.access.as_str(), "rx" | "rw") {
                fail("grant access must be rx or rw");
            }
        }
    }

    fn validate_pipe_bridge(bridge: &PipeBridgeSpec) {
        for pipe in [&bridge.host_pipe, &bridge.container_pipe] {
            if !pipe.starts_with(r"\\.\pipe\")
                || pipe.contains('\0')
                || pipe.len() > 240
                || pipe.chars().any(|character| character.is_control())
            {
                fail("pipe bridge paths must be valid local named pipes");
            }
        }
        if bridge.host_pipe == bridge.container_pipe {
            fail("pipe bridge paths must differ");
        }
    }

    fn validate_cleanup_spec(spec: &LaunchSpec) {
        validate_app_container_name(&spec.app_container);
        validate_grants(&spec.grants);
    }

    fn validate_spec(spec: &LaunchSpec) {
        validate_app_container_name(&spec.app_container);
        for text in [&spec.executable, &spec.cwd]
            .into_iter()
            .chain(spec.args.iter())
            .chain(spec.env.keys())
            .chain(spec.env.values())
        {
            if text.contains('\0') {
                fail("launch specification contains a NUL character");
            }
        }
        validate_grants(&spec.grants);
        if let Some(bridge) = &spec.pipe_bridge {
            validate_pipe_bridge(bridge);
        }
    }

    fn run(spec: LaunchSpec) -> Result<i32, String> {
        let profile = create_appcontainer_profile(&spec.app_container)?;
        let mut granted_paths: Vec<String> = Vec::new();
        let result = run_with_profile(&spec, &profile, &mut granted_paths);
        let cleanup = cleanup_grants_and_profile(&spec, &profile, &granted_paths);
        match (result, cleanup) {
            (Ok(exit_code), Ok(())) => Ok(exit_code),
            (Ok(_), Err(error)) => Err(format!(
                "provider finished but sandbox cleanup failed: {error}"
            )),
            (Err(error), Ok(())) => Err(error),
            (Err(error), Err(cleanup_error)) => {
                Err(format!("{error}; sandbox cleanup failed: {cleanup_error}"))
            }
        }
    }

    fn run_with_profile(
        spec: &LaunchSpec,
        profile: &AppContainerProfile,
        granted_paths: &mut Vec<String>,
    ) -> Result<i32, String> {
        for (index, grant) in spec.grants.iter().enumerate() {
            apply_acl_grant(&grant.path, profile.package_sid.as_ptr(), &grant.access)
                .map_err(|error| format!("sandbox grant {} failed: {error}", index + 1))?;
            granted_paths.push(grant.path.clone());
        }

        let bridge_pipe = match &spec.pipe_bridge {
            Some(bridge) => Some(create_bridge_pipe(bridge, &profile.package_sid)?),
            None => None,
        };
        if let (Some(pipe), Some(bridge)) = (bridge_pipe, &spec.pipe_bridge) {
            let pipe_handle = pipe as usize;
            let host_pipe = bridge.host_pipe.clone();
            thread::spawn(move || proxy_pipe(pipe_handle as HANDLE, &host_pipe));
        }

        let (child, job) = spawn_appcontainer(spec, profile)?;
        let wait = unsafe { WaitForSingleObject(child.hProcess, u32::MAX) };
        if wait != WAIT_OBJECT_0 {
            unsafe {
                TerminateProcess(child.hProcess, 1);
                CloseHandle(child.hThread);
                CloseHandle(child.hProcess);
                CloseHandle(job);
            }
            return Err(format!(
                "waiting for the sandboxed provider failed (wait={wait}, error={})",
                unsafe { GetLastError() }
            ));
        }
        let mut exit_code: u32 = 1;
        if unsafe { GetExitCodeProcess(child.hProcess, &mut exit_code) } == 0 {
            unsafe {
                CloseHandle(child.hThread);
                CloseHandle(child.hProcess);
                CloseHandle(job);
            }
            return Err(format!(
                "could not read the sandboxed provider exit code (error={})",
                unsafe { GetLastError() }
            ));
        }
        unsafe {
            CloseHandle(child.hThread);
            CloseHandle(child.hProcess);
            // Closing the last job handle terminates any provider descendants still running.
            CloseHandle(job);
        }
        Ok(exit_code as i32)
    }

    fn fail(message: &str) -> ! {
        eprintln!("kator-provider-sandbox: {message}");
        std::process::exit(1);
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    enum SidFree {
        Local,
        AppContainer,
    }

    struct OwnedSid {
        ptr: PSID,
        free: SidFree,
    }

    impl OwnedSid {
        fn from_raw(ptr: PSID, free: SidFree) -> Result<Self, String> {
            if ptr.is_null() {
                return Err("security identifier allocation returned null".to_string());
            }
            Ok(Self { ptr, free })
        }

        fn as_ptr(&self) -> PSID {
            self.ptr
        }

        fn string(&self) -> Result<String, String> {
            let mut raw: *mut u16 = null_mut();
            if unsafe { ConvertSidToStringSidW(self.ptr, &mut raw) } == 0 || raw.is_null() {
                return Err(format!(
                    "ConvertSidToStringSidW failed (error={})",
                    unsafe { GetLastError() }
                ));
            }
            let mut length = 0usize;
            unsafe {
                while *raw.add(length) != 0 {
                    length += 1;
                }
                let text = String::from_utf16_lossy(std::slice::from_raw_parts(raw, length));
                LocalFree(raw as _);
                Ok(text)
            }
        }
    }

    impl Drop for OwnedSid {
        fn drop(&mut self) {
            if self.ptr.is_null() {
                return;
            }
            unsafe {
                match self.free {
                    SidFree::Local => {
                        LocalFree(self.ptr as _);
                    }
                    SidFree::AppContainer => {
                        FreeSid(self.ptr);
                    }
                }
            }
        }
    }

    struct AppContainerProfile {
        package_sid: OwnedSid,
        capability_sids: Vec<OwnedSid>,
    }

    fn derive_appcontainer_sid(name: &str) -> Result<OwnedSid, String> {
        let name_wide = wide(name);
        let mut raw_sid: PSID = null_mut();
        let hr =
            unsafe { DeriveAppContainerSidFromAppContainerName(name_wide.as_ptr(), &mut raw_sid) };
        if hr < 0 {
            return Err(format!(
                "DeriveAppContainerSidFromAppContainerName failed (hr=0x{:08x})",
                hr as u32
            ));
        }
        OwnedSid::from_raw(raw_sid, SidFree::AppContainer)
    }

    fn derive_capability_sid(name: &str) -> Result<OwnedSid, String> {
        let name_wide = wide(name);
        let mut group_sids: *mut PSID = null_mut();
        let mut group_count = 0u32;
        let mut capability_sids: *mut PSID = null_mut();
        let mut capability_count = 0u32;
        let ok = unsafe {
            DeriveCapabilitySidsFromName(
                name_wide.as_ptr(),
                &mut group_sids,
                &mut group_count,
                &mut capability_sids,
                &mut capability_count,
            )
        };
        if ok == 0 {
            return Err(format!(
                "DeriveCapabilitySidsFromName failed (error={})",
                unsafe { GetLastError() }
            ));
        }
        let mut owned_capability: Option<OwnedSid> = None;
        unsafe {
            if !capability_sids.is_null() {
                for index in 0..capability_count as usize {
                    let sid = *capability_sids.add(index);
                    if sid.is_null() {
                        continue;
                    }
                    if owned_capability.is_none() {
                        owned_capability = Some(OwnedSid {
                            ptr: sid,
                            free: SidFree::Local,
                        });
                    } else {
                        LocalFree(sid as _);
                    }
                }
                LocalFree(capability_sids as _);
            }
            if !group_sids.is_null() {
                for index in 0..group_count as usize {
                    let sid = *group_sids.add(index);
                    if !sid.is_null() {
                        LocalFree(sid as _);
                    }
                }
                LocalFree(group_sids as _);
            }
        }
        owned_capability.ok_or_else(|| format!("capability SID for {name} is unavailable"))
    }

    fn capability_entries(capabilities: &[OwnedSid]) -> Vec<SID_AND_ATTRIBUTES> {
        capabilities
            .iter()
            .map(|sid| SID_AND_ATTRIBUTES {
                Sid: sid.as_ptr(),
                Attributes: SE_GROUP_ENABLED as u32,
            })
            .collect()
    }

    fn create_appcontainer_profile(name: &str) -> Result<AppContainerProfile, String> {
        let internet_client = derive_capability_sid(INTERNET_CLIENT_CAPABILITY)?;
        let capability_sids = vec![internet_client];
        let mut capability_entries = capability_entries(&capability_sids);
        let name_wide = wide(name);
        let mut raw_sid: PSID = null_mut();
        let hr = unsafe {
            CreateAppContainerProfile(
                name_wide.as_ptr(),
                name_wide.as_ptr(),
                name_wide.as_ptr(),
                capability_entries.as_mut_ptr(),
                capability_entries.len() as u32,
                &mut raw_sid,
            )
        };
        if hr >= 0 {
            let package_sid = OwnedSid::from_raw(raw_sid, SidFree::AppContainer)?;
            return Ok(AppContainerProfile {
                package_sid,
                capability_sids,
            });
        }
        if hr != HRESULT_ALREADY_EXISTS {
            return Err(format!(
                "CreateAppContainerProfile failed (hr=0x{:08x})",
                hr as u32
            ));
        }
        let package_sid = derive_appcontainer_sid(name)?;
        Ok(AppContainerProfile {
            package_sid,
            capability_sids,
        })
    }

    fn delete_appcontainer_profile(name: &str) -> Result<(), String> {
        let name_wide = wide(name);
        let hr = unsafe { DeleteAppContainerProfile(name_wide.as_ptr()) };
        if hr >= 0 || hr == HRESULT_NOT_FOUND {
            return Ok(());
        }
        Err(format!(
            "DeleteAppContainerProfile failed (hr=0x{:08x})",
            hr as u32
        ))
    }

    fn cleanup_grants_and_profile(
        spec: &LaunchSpec,
        profile: &AppContainerProfile,
        granted_paths: &[String],
    ) -> Result<(), String> {
        let mut first_error: Option<String> = None;
        for path in granted_paths.iter().rev() {
            if let Err(error) = revoke_acl_grant(path, profile.package_sid.as_ptr()) {
                first_error.get_or_insert(error);
            }
        }
        if let Err(error) = delete_appcontainer_profile(&spec.app_container) {
            first_error.get_or_insert(error);
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    fn cleanup_spec(spec: &LaunchSpec) -> Result<(), String> {
        let package_sid = derive_appcontainer_sid(&spec.app_container)?;
        let mut first_error: Option<String> = None;
        for grant in spec.grants.iter().rev() {
            if let Err(error) = revoke_acl_grant(&grant.path, package_sid.as_ptr()) {
                first_error.get_or_insert(error);
            }
        }
        if let Err(error) = delete_appcontainer_profile(&spec.app_container) {
            first_error.get_or_insert(error);
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    fn current_user_sid_string() -> Result<String, String> {
        let mut token: HANDLE = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0
            || token.is_null()
        {
            return Err(format!("OpenProcessToken failed (error={})", unsafe {
                GetLastError()
            }));
        }
        let mut size = 0u32;
        unsafe {
            GetTokenInformation(token, TokenUser, null_mut(), 0, &mut size);
        }
        if size == 0 {
            unsafe {
                CloseHandle(token);
            }
            return Err("could not size the current user token".to_string());
        }
        let mut buffer = vec![0u8; size as usize];
        let ok = unsafe {
            GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr() as *mut c_void,
                size,
                &mut size,
            )
        };
        unsafe {
            CloseHandle(token);
        }
        if ok == 0 {
            return Err(format!("GetTokenInformation failed (error={})", unsafe {
                GetLastError()
            }));
        }
        let token_user = unsafe { &*(buffer.as_ptr() as *const TOKEN_USER) };
        let mut raw: *mut u16 = null_mut();
        if unsafe { ConvertSidToStringSidW(token_user.User.Sid, &mut raw) } == 0 || raw.is_null() {
            return Err(format!(
                "ConvertSidToStringSidW failed (error={})",
                unsafe { GetLastError() }
            ));
        }
        let mut length = 0usize;
        unsafe {
            while *raw.add(length) != 0 {
                length += 1;
            }
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(raw, length));
            LocalFree(raw as _);
            Ok(text)
        }
    }

    /// Serializes DACL read-modify-write across helpers: concurrent turns grant on the same
    /// provider executable, and an unserialized update would drop a grant or a revoke.
    struct AclLock(HANDLE);

    impl AclLock {
        fn acquire() -> Result<Self, String> {
            const WAIT_ABANDONED: u32 = 0x80;
            let name = wide(r"Local\KatorProviderSandboxAcl");
            let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
            if handle.is_null() {
                return Err(format!("CreateMutexW failed (error={})", unsafe {
                    GetLastError()
                }));
            }
            let wait = unsafe { WaitForSingleObject(handle, 15_000) };
            if wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED {
                unsafe {
                    CloseHandle(handle);
                }
                return Err(format!("could not acquire the ACL lock (wait={wait})"));
            }
            Ok(Self(handle))
        }
    }

    impl Drop for AclLock {
        fn drop(&mut self) {
            unsafe {
                ReleaseMutex(self.0);
                CloseHandle(self.0);
            }
        }
    }

    fn apply_acl_grant(path: &str, sid: PSID, access: &str) -> Result<(), String> {
        let _lock = AclLock::acquire()?;
        let metadata =
            fs::metadata(path).map_err(|error| format!("grant target unavailable: {error}"))?;
        let wide_path = wide(path);
        let mut old_dacl: *mut ACL = null_mut();
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        let result = unsafe {
            GetNamedSecurityInfoW(
                wide_path.as_ptr(),
                1, // SE_FILE_OBJECT
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut old_dacl,
                null_mut(),
                &mut descriptor,
            )
        };
        if result != ERROR_SUCCESS {
            return Err(format!("GetNamedSecurityInfoW failed (error={result})"));
        }
        let permissions = if access == "rw" {
            FILE_GENERIC_READ
                | FILE_GENERIC_WRITE
                | FILE_GENERIC_EXECUTE
                | DELETE_ACCESS
                | if metadata.is_dir() {
                    FILE_DELETE_CHILD
                } else {
                    0
                }
        } else {
            FILE_GENERIC_READ | FILE_GENERIC_EXECUTE
        };
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: permissions,
            grfAccessMode: GRANT_ACCESS,
            grfInheritance: if metadata.is_dir() {
                SUB_CONTAINERS_AND_OBJECTS_INHERIT
            } else {
                0
            },
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: 0,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid as *mut u16,
            },
        };
        let mut new_dacl: *mut ACL = null_mut();
        let acl_result = unsafe { SetEntriesInAclW(1, &entry, old_dacl, &mut new_dacl) };
        if acl_result != ERROR_SUCCESS {
            unsafe {
                LocalFree(descriptor as _);
            }
            return Err(format!("SetEntriesInAclW failed (error={acl_result})"));
        }
        let set_result = unsafe {
            SetNamedSecurityInfoW(
                wide_path.as_ptr(),
                1,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_dacl,
                null_mut(),
            )
        };
        unsafe {
            LocalFree(new_dacl as _);
            LocalFree(descriptor as _);
        }
        if set_result != ERROR_SUCCESS {
            return Err(format!("SetNamedSecurityInfoW failed (error={set_result})"));
        }
        Ok(())
    }

    fn revoke_acl_grant(path: &str, sid: PSID) -> Result<(), String> {
        if fs::metadata(path).is_err() {
            return Ok(());
        }
        let _lock = AclLock::acquire()?;
        let wide_path = wide(path);
        let mut old_dacl: *mut ACL = null_mut();
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        let result = unsafe {
            GetNamedSecurityInfoW(
                wide_path.as_ptr(),
                1, // SE_FILE_OBJECT
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut old_dacl,
                null_mut(),
                &mut descriptor,
            )
        };
        if result != ERROR_SUCCESS {
            return Err(format!("GetNamedSecurityInfoW failed (error={result})"));
        }
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: 0,
            grfAccessMode: REVOKE_ACCESS,
            grfInheritance: 0,
            Trustee: TRUSTEE_W {
                pMultipleTrustee: null_mut(),
                MultipleTrusteeOperation: 0,
                TrusteeForm: TRUSTEE_IS_SID,
                TrusteeType: TRUSTEE_IS_UNKNOWN,
                ptstrName: sid as *mut u16,
            },
        };
        let mut new_dacl: *mut ACL = null_mut();
        let acl_result = unsafe { SetEntriesInAclW(1, &entry, old_dacl, &mut new_dacl) };
        if acl_result != ERROR_SUCCESS {
            unsafe {
                LocalFree(descriptor as _);
            }
            return Err(format!("SetEntriesInAclW failed (error={acl_result})"));
        }
        let set_result = unsafe {
            SetNamedSecurityInfoW(
                wide_path.as_ptr(),
                1,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                new_dacl,
                null_mut(),
            )
        };
        unsafe {
            LocalFree(new_dacl as _);
            LocalFree(descriptor as _);
        }
        if set_result != ERROR_SUCCESS {
            return Err(format!("SetNamedSecurityInfoW failed (error={set_result})"));
        }
        Ok(())
    }

    fn create_bridge_pipe(spec: &PipeBridgeSpec, package_sid: &OwnedSid) -> Result<HANDLE, String> {
        let package_sid_text = package_sid.string()?;
        let user_sid_text = current_user_sid_string()?;
        let sddl = format!(
            "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;{user_sid_text})(A;;GRGW;;;{package_sid_text})"
        );
        let wide_sddl = wide(&sddl);
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide_sddl.as_ptr(),
                1, // SDDL_REVISION_1
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(format!(
                "could not build the MCP pipe security descriptor (error={})",
                unsafe { GetLastError() }
            ));
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let wide_pipe = wide(&spec.container_pipe);
        let pipe = unsafe {
            CreateNamedPipeW(
                wide_pipe.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                65_536,
                65_536,
                0,
                &attributes,
            )
        };
        unsafe {
            LocalFree(descriptor as _);
        }
        if pipe == INVALID_HANDLE_VALUE || pipe.is_null() {
            return Err(format!(
                "could not create the MCP bridge pipe (error={})",
                unsafe { GetLastError() }
            ));
        }
        Ok(pipe)
    }

    fn proxy_pipe(pipe: HANDLE, host_pipe: &str) {
        let event = unsafe { CreateEventW(null(), 0, 0, null()) };
        if event.is_null() {
            unsafe {
                CloseHandle(pipe);
            }
            return;
        }
        let reverse_event = unsafe { CreateEventW(null(), 0, 0, null()) };
        if reverse_event.is_null() {
            unsafe {
                CloseHandle(event);
                CloseHandle(pipe);
            }
            return;
        }
        let mut connect_overlapped: OVERLAPPED = unsafe { zeroed() };
        connect_overlapped.hEvent = event;
        let connected = unsafe { ConnectNamedPipe(pipe, &mut connect_overlapped) };
        if connected == 0 {
            let error = unsafe { GetLastError() };
            if error == ERROR_IO_PENDING {
                let wait = unsafe { WaitForSingleObject(event, u32::MAX) };
                let mut transferred = 0u32;
                if wait != WAIT_OBJECT_0
                    || unsafe {
                        GetOverlappedResult(pipe, &connect_overlapped, &mut transferred, 0)
                    } == 0
                {
                    unsafe {
                        CloseHandle(event);
                        CloseHandle(reverse_event);
                        CloseHandle(pipe);
                    }
                    return;
                }
            } else if error != ERROR_PIPE_CONNECTED {
                unsafe {
                    CloseHandle(event);
                    CloseHandle(reverse_event);
                    CloseHandle(pipe);
                }
                return;
            }
        }
        let wide_host = wide(host_pipe);
        let mut host = INVALID_HANDLE_VALUE;
        for _ in 0..100 {
            host = unsafe {
                CreateFileW(
                    wide_host.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    0,
                    null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    null_mut(),
                )
            };
            if host != INVALID_HANDLE_VALUE && !host.is_null() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        if host == INVALID_HANDLE_VALUE || host.is_null() {
            unsafe {
                CloseHandle(event);
                CloseHandle(reverse_event);
                CloseHandle(pipe);
            }
            return;
        }
        let host_to_pipe = host as usize;
        let pipe_to_host = pipe as usize;
        let event_usize = event as usize;
        let reverse_event_usize = reverse_event as usize;
        let copy_thread = thread::spawn(move || {
            copy_pipe_bytes(
                host_to_pipe as _,
                pipe_to_host as _,
                reverse_event_usize as _,
            );
            unsafe {
                CloseHandle(pipe_to_host as _);
            }
        });
        copy_pipe_bytes(pipe_to_host as _, host_to_pipe as _, event_usize as _);
        unsafe {
            CloseHandle(host_to_pipe as _);
        }
        let _ = copy_thread.join();
        unsafe {
            CloseHandle(event_usize as _);
            CloseHandle(reverse_event_usize as _);
        }
    }

    fn overlapped_transfer(
        handle: HANDLE,
        event: HANDLE,
        buffer: *mut u8,
        length: u32,
        write: bool,
    ) -> Option<u32> {
        let mut overlapped: OVERLAPPED = unsafe { zeroed() };
        overlapped.hEvent = event;
        let started = unsafe {
            if write {
                WriteFile(handle, buffer, length, null_mut(), &mut overlapped)
            } else {
                ReadFile(handle, buffer, length, null_mut(), &mut overlapped)
            }
        };
        if started == 0 {
            let error = unsafe { GetLastError() };
            if error != ERROR_IO_PENDING {
                return None;
            }
            if unsafe { WaitForSingleObject(event, u32::MAX) } != WAIT_OBJECT_0 {
                return None;
            }
        }
        let mut transferred = 0u32;
        if unsafe { GetOverlappedResult(handle, &overlapped, &mut transferred, 0) } == 0 {
            return None;
        }
        if transferred == 0 {
            return None;
        }
        Some(transferred)
    }

    fn copy_pipe_bytes(source: HANDLE, destination: HANDLE, event: HANDLE) {
        let mut buffer = [0u8; 16_384];
        loop {
            let Some(read) = overlapped_transfer(
                source,
                event,
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                false,
            ) else {
                return;
            };
            let mut offset = 0usize;
            while offset < read as usize {
                let chunk = &mut buffer[offset..read as usize];
                let Some(written) = overlapped_transfer(
                    destination,
                    event,
                    chunk.as_mut_ptr(),
                    chunk.len() as u32,
                    true,
                ) else {
                    return;
                };
                offset += written as usize;
            }
        }
    }

    fn quote_arg(argument: &str) -> String {
        if !argument.is_empty() && !argument.contains([' ', '\t', '"']) {
            return argument.to_string();
        }
        let mut quoted = String::from("\"");
        let mut backslashes = 0usize;
        for character in argument.chars() {
            if character == '\\' {
                backslashes += 1;
            } else if character == '"' {
                quoted.push_str(&"\\".repeat(backslashes * 2 + 1));
                quoted.push('"');
                backslashes = 0;
            } else {
                if backslashes > 0 {
                    quoted.push_str(&"\\".repeat(backslashes));
                    backslashes = 0;
                }
                quoted.push(character);
            }
        }
        if backslashes > 0 {
            quoted.push_str(&"\\".repeat(backslashes * 2));
        }
        quoted.push('"');
        quoted
    }

    fn command_line(executable: &str, args: &[String]) -> String {
        let mut line = quote_arg(executable);
        for argument in args {
            line.push(' ');
            line.push_str(&quote_arg(argument));
        }
        line
    }

    fn environment_block(env: &BTreeMap<String, String>) -> Vec<u16> {
        let mut entries: Vec<String> = env
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect();
        entries.sort_by_key(|entry| entry.to_ascii_uppercase());
        let mut block: Vec<u16> = entries
            .iter()
            .flat_map(|entry| entry.encode_utf16().chain(std::iter::once(0)))
            .collect();
        block.push(0);
        block
    }

    fn aligned_attribute_storage(size: usize) -> Vec<usize> {
        let words = size.div_ceil(size_of::<usize>());
        vec![0usize; words]
    }

    fn spawn_appcontainer(
        spec: &LaunchSpec,
        profile: &AppContainerProfile,
    ) -> Result<(PROCESS_INFORMATION, HANDLE), String> {
        let job = unsafe { CreateJobObjectW(null(), null()) };
        if job.is_null() {
            return Err(format!(
                "could not create the provider Job Object (error={})",
                unsafe { GetLastError() }
            ));
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const c_void,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            let error = unsafe { GetLastError() };
            unsafe {
                CloseHandle(job);
            }
            return Err(format!(
                "could not configure the provider Job Object (error={error})"
            ));
        }

        let stdin = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
        let stdout = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
        let stderr = unsafe { GetStdHandle(STD_ERROR_HANDLE) };
        for handle in [stdin, stdout, stderr] {
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(job);
                }
                return Err("standard input/output/error handles are unavailable".to_string());
            }
            if unsafe {
                windows_sys::Win32::Foundation::SetHandleInformation(
                    handle,
                    HANDLE_FLAG_INHERIT,
                    HANDLE_FLAG_INHERIT,
                )
            } == 0
            {
                let error = unsafe { GetLastError() };
                unsafe {
                    CloseHandle(job);
                }
                return Err(format!(
                    "could not make standard handles inheritable (error={error})"
                ));
            }
        }

        let wide_executable = wide(&spec.executable);
        let mut wide_command = wide(&command_line(&spec.executable, &spec.args));
        let wide_cwd = wide(&spec.cwd);
        let env_block = environment_block(&spec.env);

        let mut capabilities = capability_entries(&profile.capability_sids);
        let security_capabilities = SECURITY_CAPABILITIES {
            AppContainerSid: profile.package_sid.as_ptr(),
            Capabilities: capabilities.as_mut_ptr(),
            CapabilityCount: capabilities.len() as u32,
            Reserved: 0,
        };

        let mut attribute_size = 0usize;
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), 2, 0, &mut attribute_size);
        }
        if attribute_size == 0 {
            unsafe {
                CloseHandle(job);
            }
            return Err(format!(
                "could not size the provider attribute list (error={})",
                unsafe { GetLastError() }
            ));
        }
        let mut attribute_storage = aligned_attribute_storage(attribute_size);
        let attribute_list = attribute_storage.as_mut_ptr() as *mut c_void;
        if unsafe { InitializeProcThreadAttributeList(attribute_list, 2, 0, &mut attribute_size) }
            == 0
        {
            let error = unsafe { GetLastError() };
            unsafe {
                CloseHandle(job);
            }
            return Err(format!(
                "could not initialize the provider attribute list (error={error})"
            ));
        }
        let cleanup_failed_setup = |job: HANDLE, list: bool, message: String| -> String {
            unsafe {
                if list {
                    DeleteProcThreadAttributeList(attribute_list);
                }
                CloseHandle(job);
            }
            message
        };

        if unsafe {
            UpdateProcThreadAttribute(
                attribute_list,
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                &security_capabilities as *const _ as *const c_void,
                size_of::<SECURITY_CAPABILITIES>(),
                null_mut(),
                null_mut(),
            )
        } == 0
        {
            let error = unsafe { GetLastError() };
            return Err(cleanup_failed_setup(
                job,
                true,
                format!("could not attach the AppContainer capabilities (error={error})"),
            ));
        }
        let handles = [stdin, stdout, stderr];
        if unsafe {
            UpdateProcThreadAttribute(
                attribute_list,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr() as *const c_void,
                size_of::<[HANDLE; 3]>(),
                null_mut(),
                null_mut(),
            )
        } == 0
        {
            let error = unsafe { GetLastError() };
            return Err(cleanup_failed_setup(
                job,
                true,
                format!("could not restrict inherited provider handles (error={error})"),
            ));
        }

        let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        startup.StartupInfo.wShowWindow = SW_HIDE as u16;
        startup.StartupInfo.hStdInput = stdin;
        startup.StartupInfo.hStdOutput = stdout;
        startup.StartupInfo.hStdError = stderr;
        startup.lpAttributeList = attribute_list as _;

        let mut process_info: PROCESS_INFORMATION = unsafe { zeroed() };
        let created = unsafe {
            CreateProcessW(
                wide_executable.as_ptr(),
                wide_command.as_mut_ptr(),
                null_mut(),
                null_mut(),
                1,
                EXTENDED_STARTUPINFO_PRESENT
                    | CREATE_UNICODE_ENVIRONMENT
                    | CREATE_SUSPENDED
                    | CREATE_NEW_PROCESS_GROUP
                    | CREATE_NO_WINDOW,
                env_block.as_ptr() as *const c_void,
                wide_cwd.as_ptr(),
                &startup.StartupInfo,
                &mut process_info,
            )
        };
        let create_error = if created == 0 {
            Some(unsafe { GetLastError() })
        } else {
            None
        };
        unsafe {
            DeleteProcThreadAttributeList(attribute_list);
        }
        if let Some(error) = create_error {
            unsafe {
                CloseHandle(job);
            }
            return Err(format!(
                "could not start the AppContainer provider (error={error})"
            ));
        }
        if unsafe { AssignProcessToJobObject(job, process_info.hProcess) } == 0 {
            let error = unsafe { GetLastError() };
            unsafe {
                TerminateProcess(process_info.hProcess, 1);
                CloseHandle(process_info.hThread);
                CloseHandle(process_info.hProcess);
                CloseHandle(job);
            }
            return Err(format!(
                "could not assign the provider to its Job Object (error={error})"
            ));
        }
        if unsafe { ResumeThread(process_info.hThread) } == u32::MAX {
            let error = unsafe { GetLastError() };
            unsafe {
                TerminateProcess(process_info.hProcess, 1);
                CloseHandle(process_info.hThread);
                CloseHandle(process_info.hProcess);
                CloseHandle(job);
            }
            return Err(format!(
                "could not resume the provider process (error={error})"
            ));
        }
        Ok((process_info, job))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn quotes_windows_arguments_without_shell_expansion() {
            assert_eq!(quote_arg("plain"), "plain");
            assert_eq!(quote_arg("two words"), "\"two words\"");
            assert_eq!(quote_arg("say \"hi\""), "\"say \\\"hi\\\"\"");
            assert_eq!(quote_arg("trail\\"), "trail\\");
            assert_eq!(quote_arg("with space\\"), "\"with space\\\\\"");
            assert_eq!(
                command_line("C:\\Program Files\\kator.exe", &["a b".to_string()]),
                "\"C:\\Program Files\\kator.exe\" \"a b\""
            );
        }

        #[test]
        fn builds_a_sorted_double_nul_environment_block() {
            let mut env = BTreeMap::new();
            env.insert("B".to_string(), "2".to_string());
            env.insert("a".to_string(), "1".to_string());
            let block = environment_block(&env);
            let text: Vec<u16> = block;
            let decoded: Vec<String> = text
                .split(|unit| *unit == 0)
                .filter(|part| !part.is_empty())
                .map(|part| String::from_utf16_lossy(part))
                .collect();
            assert_eq!(decoded, vec!["a=1", "B=2"]);
            assert_eq!(text.last(), Some(&0));
            assert_eq!(text.get(text.len() - 2), Some(&0));
        }
    }
}

#[cfg(windows)]
fn main() {
    imp::main();
}
