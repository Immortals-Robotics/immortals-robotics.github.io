//! Stands in for `socket2`, which does not build for the browser. Opening a socket fails.
use std::io::{Error, ErrorKind, Result};
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::time::Duration;

pub enum InterfaceIndexOrAddress { Index(u32), Address(Ipv4Addr) }
pub struct Domain;
impl Domain { pub const IPV4: Self = Self; }
pub struct Type;
impl Type { pub const DGRAM: Self = Self; pub const STREAM: Self = Self; }
pub struct Protocol;
impl Protocol { pub const UDP: Self = Self; }
pub struct SockAddr;
impl From<SocketAddr> for SockAddr { fn from(_: SocketAddr) -> Self { Self } }
impl From<std::net::SocketAddrV4> for SockAddr { fn from(_: std::net::SocketAddrV4) -> Self { Self } }

fn none<T>() -> Result<T> { Err(Error::from(ErrorKind::Unsupported)) }

pub struct Socket;
impl Socket {
    pub fn new(_: Domain, _: Type, _: Option<Protocol>) -> Result<Self> { none() }
    pub fn set_reuse_address(&self, _: bool) -> Result<()> { none() }
    pub fn set_recv_buffer_size(&self, _: usize) -> Result<()> { none() }
    pub fn bind(&self, _: &SockAddr) -> Result<()> { none() }
    pub fn set_read_timeout(&self, _: Option<Duration>) -> Result<()> { none() }
}
impl From<Socket> for UdpSocket { fn from(_: Socket) -> Self { unreachable!("no socket can be opened") } }

pub struct SockRef;
impl From<&UdpSocket> for SockRef { fn from(_: &UdpSocket) -> Self { Self } }
impl SockRef {
    pub fn set_multicast_if_v4(&self, _: &Ipv4Addr) -> Result<()> { none() }
    pub fn join_multicast_v4_n(&self, _: &Ipv4Addr, _: &InterfaceIndexOrAddress) -> Result<()> { none() }
    pub fn leave_multicast_v4_n(&self, _: &Ipv4Addr, _: &InterfaceIndexOrAddress) -> Result<()> { none() }
}
