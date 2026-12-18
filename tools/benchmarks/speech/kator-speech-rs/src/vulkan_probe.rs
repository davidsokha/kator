//! Lists the Vulkan devices the GPU driver exposes, for automatic device selection.
//!
//! Only core Vulkan 1.0 entry points exported by the loader (`vulkan-1.dll`, which every Vulkan
//! GPU driver installs) are used: create an instance, enumerate physical devices, read their
//! properties and memory heaps, destroy the instance. Nothing is allocated on a device. The device
//! `index` is the enumeration order, the order `GGML_VK_VISIBLE_DEVICES` refers to.

use libloading::{Library, Symbol};
use serde::Serialize;
use std::ffi::{c_char, c_void, CStr};

type VkInstance = *mut c_void;
type VkPhysicalDevice = *mut c_void;
type VkResult = i32;

const VK_STRUCTURE_TYPE_APPLICATION_INFO: u32 = 0;
const VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO: u32 = 1;
const VK_API_VERSION_1_0: u32 = 1 << 22;
const VK_MEMORY_HEAP_DEVICE_LOCAL_BIT: u32 = 0x1;

#[repr(C)]
struct VkApplicationInfo {
    s_type: u32,
    p_next: *const c_void,
    p_application_name: *const c_char,
    application_version: u32,
    p_engine_name: *const c_char,
    engine_version: u32,
    api_version: u32,
}

#[repr(C)]
struct VkInstanceCreateInfo {
    s_type: u32,
    p_next: *const c_void,
    flags: u32,
    p_application_info: *const VkApplicationInfo,
    enabled_layer_count: u32,
    pp_enabled_layer_names: *const *const c_char,
    enabled_extension_count: u32,
    pp_enabled_extension_names: *const *const c_char,
}

/// `VkPhysicalDeviceProperties` up to `deviceName`; the rest (pipeline cache UUID, limits and
/// sparse properties, 824 bytes in total) is kept as padding so the driver has room to write it.
#[repr(C)]
struct VkPhysicalDeviceProperties {
    api_version: u32,
    driver_version: u32,
    vendor_id: u32,
    device_id: u32,
    device_type: u32,
    device_name: [c_char; 256],
    _rest: [u64; 72],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct VkMemoryType {
    property_flags: u32,
    heap_index: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct VkMemoryHeap {
    size: u64,
    flags: u32,
}

#[repr(C)]
struct VkPhysicalDeviceMemoryProperties {
    memory_type_count: u32,
    memory_types: [VkMemoryType; 32],
    memory_heap_count: u32,
    memory_heaps: [VkMemoryHeap; 16],
}

type CreateInstance = unsafe extern "system" fn(
    *const VkInstanceCreateInfo,
    *const c_void,
    *mut VkInstance,
) -> VkResult;
type DestroyInstance = unsafe extern "system" fn(VkInstance, *const c_void);
type EnumeratePhysicalDevices =
    unsafe extern "system" fn(VkInstance, *mut u32, *mut VkPhysicalDevice) -> VkResult;
type GetProperties = unsafe extern "system" fn(VkPhysicalDevice, *mut VkPhysicalDeviceProperties);
type GetMemoryProperties =
    unsafe extern "system" fn(VkPhysicalDevice, *mut VkPhysicalDeviceMemoryProperties);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuDevice {
    pub index: u32,
    pub name: String,
    /// `discrete`, `integrated`, `virtual`, `cpu` (a software rasterizer) or `other`.
    pub kind: &'static str,
    pub vendor_id: u32,
    pub api_version: String,
    /// Sum of the device-local memory heaps; for an integrated GPU this is shared system memory.
    pub device_local_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuDevicesReport {
    pub contract: &'static str,
    /// Whether the Vulkan loader could be opened and an instance created.
    pub vulkan_available: bool,
    pub devices: Vec<GpuDevice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

fn device_kind(value: u32) -> &'static str {
    match value {
        1 => "integrated",
        2 => "discrete",
        3 => "virtual",
        4 => "cpu",
        _ => "other",
    }
}

fn unavailable(problem: String) -> GpuDevicesReport {
    GpuDevicesReport {
        contract: "kator-gpu-devices",
        vulkan_available: false,
        devices: Vec::new(),
        problem: Some(problem),
    }
}

pub fn probe() -> GpuDevicesReport {
    let loader_name = if cfg!(windows) {
        "vulkan-1.dll"
    } else {
        "libvulkan.so.1"
    };
    // SAFETY: loading the system Vulkan loader runs its initialisation, which is what every Vulkan
    // application does; the library stays loaded until this function returns.
    let lib = match unsafe { Library::new(loader_name) } {
        Ok(lib) => lib,
        Err(_) => return unavailable("vulkan-loader-missing".to_string()),
    };
    unsafe {
        let symbols = (
            lib.get::<CreateInstance>(b"vkCreateInstance\0"),
            lib.get::<DestroyInstance>(b"vkDestroyInstance\0"),
            lib.get::<EnumeratePhysicalDevices>(b"vkEnumeratePhysicalDevices\0"),
            lib.get::<GetProperties>(b"vkGetPhysicalDeviceProperties\0"),
            lib.get::<GetMemoryProperties>(b"vkGetPhysicalDeviceMemoryProperties\0"),
        );
        let (Ok(create), Ok(destroy), Ok(enumerate), Ok(properties), Ok(memory)) = symbols else {
            return unavailable("vulkan-loader-incomplete".to_string());
        };
        let (create, destroy, enumerate, properties, memory): (
            Symbol<CreateInstance>,
            Symbol<DestroyInstance>,
            Symbol<EnumeratePhysicalDevices>,
            Symbol<GetProperties>,
            Symbol<GetMemoryProperties>,
        ) = (create, destroy, enumerate, properties, memory);

        let app_name = b"kator-gpu-probe\0";
        let app = VkApplicationInfo {
            s_type: VK_STRUCTURE_TYPE_APPLICATION_INFO,
            p_next: std::ptr::null(),
            p_application_name: app_name.as_ptr() as *const c_char,
            application_version: 1,
            p_engine_name: std::ptr::null(),
            engine_version: 0,
            // Enumeration needs nothing newer, and a 1.0-only driver rejects a higher request.
            api_version: VK_API_VERSION_1_0,
        };
        let info = VkInstanceCreateInfo {
            s_type: VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO,
            p_next: std::ptr::null(),
            flags: 0,
            p_application_info: &app,
            enabled_layer_count: 0,
            pp_enabled_layer_names: std::ptr::null(),
            enabled_extension_count: 0,
            pp_enabled_extension_names: std::ptr::null(),
        };
        let mut instance: VkInstance = std::ptr::null_mut();
        let result = create(&info, std::ptr::null(), &mut instance);
        if result != 0 || instance.is_null() {
            return unavailable(format!("vkCreateInstance failed ({result})"));
        }

        let mut count: u32 = 0;
        let mut handles: Vec<VkPhysicalDevice> = Vec::new();
        if enumerate(instance, &mut count, std::ptr::null_mut()) == 0 && count > 0 {
            handles = vec![std::ptr::null_mut(); count as usize];
            // VK_INCOMPLETE (5) still fills the first `count` entries.
            let status = enumerate(instance, &mut count, handles.as_mut_ptr());
            if status != 0 && status != 5 {
                handles.clear();
            }
            handles.truncate(count as usize);
        }

        let mut devices = Vec::with_capacity(handles.len());
        for (index, handle) in handles.iter().enumerate() {
            let mut props: VkPhysicalDeviceProperties = std::mem::zeroed();
            properties(*handle, &mut props);
            let mut mem: VkPhysicalDeviceMemoryProperties = std::mem::zeroed();
            memory(*handle, &mut mem);
            let heaps = mem.memory_heap_count.min(16) as usize;
            let device_local_bytes = mem.memory_heaps[..heaps]
                .iter()
                .filter(|heap| heap.flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT != 0)
                .map(|heap| heap.size)
                .sum();
            let name = CStr::from_ptr(props.device_name.as_ptr())
                .to_string_lossy()
                .into_owned();
            let v = props.api_version;
            devices.push(GpuDevice {
                index: index as u32,
                name,
                kind: device_kind(props.device_type),
                vendor_id: props.vendor_id,
                api_version: format!("{}.{}.{}", (v >> 22) & 0x7f, (v >> 12) & 0x3ff, v & 0xfff),
                device_local_bytes,
            });
        }
        destroy(instance, std::ptr::null());
        GpuDevicesReport {
            contract: "kator-gpu-devices",
            vulkan_available: true,
            devices,
            problem: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn struct_layouts_match_the_vulkan_headers() {
        // Sizes from the Vulkan 1.0 headers on 64-bit targets. The properties struct only needs to
        // be at least as large as the real one (824 bytes) because the driver writes all of it.
        assert!(std::mem::size_of::<VkPhysicalDeviceProperties>() >= 824);
        assert_eq!(
            std::mem::offset_of!(VkPhysicalDeviceProperties, device_name),
            20
        );
        assert_eq!(std::mem::size_of::<VkPhysicalDeviceMemoryProperties>(), 520);
        assert_eq!(std::mem::size_of::<VkInstanceCreateInfo>(), 64);
        assert_eq!(std::mem::size_of::<VkApplicationInfo>(), 48);
    }

    #[test]
    fn device_types_map_to_names() {
        assert_eq!(device_kind(1), "integrated");
        assert_eq!(device_kind(2), "discrete");
        assert_eq!(device_kind(4), "cpu");
        assert_eq!(device_kind(99), "other");
    }
}
