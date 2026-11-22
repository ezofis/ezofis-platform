"""Outbound network guard for web-service tools (Phase 4, P4-6b): the platform deny-list and the DNS re-check.

Two layers protect the network, and this is the second (the first is the per-agent allow-list in the definition):

* a PLATFORM deny-list no agent can switch off: a call is refused when the host name resolves to ANY address that is not a normal public
  one (private, loopback, link-local, multicast, reserved, unspecified, carrier-grade NAT, cloud metadata, or an IPv6 form that embeds such an
  IPv4 address: IPv4-mapped, 6to4, Teredo, NAT64);
* the resolution is done HERE, checked, and the connection then goes to the address that was checked (``Resolved.ip``), with the host name
  kept for the certificate and the Host header. A second DNS answer (DNS rebinding) is never used. Redirects start the whole check over.

Pure functions plus an injectable resolver, so every rule is tested offline. ``deny_extra`` lets an operator add more hosts or networks
(settings ``AGENT_BUILDER_HTTP_DENY``: comma-separated host names, ``*.suffix`` wildcards and CIDR networks).
"""
from __future__ import annotations

import asyncio
import ipaddress
import socket
from dataclasses import dataclass, field
from typing import Optional, Protocol, Union

IP = Union[ipaddress.IPv4Address, ipaddress.IPv6Address]

# Not "global" by the standard library's reading, or global but never a place an agent should call.
_EXTRA_NETWORKS = tuple(ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
    "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "255.255.255.255/32",
    "::/128", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8", "2001:db8::/32", "100::/64",
))
# Cloud metadata endpoints by address (also covered above, kept as an explicit, documented list).
METADATA_ADDRESSES = frozenset({"169.254.169.254", "169.254.170.2", "169.254.169.123", "100.100.100.200", "192.0.0.192", "fd00:ec2::254"})


class NetworkRefused(Exception):
    """A call the guard will not make. The message is plain language and safe to show (it never contains a secret or an address the
    caller did not already name)."""


def _embedded_v4(ip: ipaddress.IPv6Address) -> Optional[ipaddress.IPv4Address]:
    if ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    if ip.sixtofour is not None:  # 2002::/16
        return ip.sixtofour
    if ip.teredo is not None:  # 2001::/32
        return ip.teredo[1]
    packed = ip.packed
    if packed[:12] == bytes.fromhex("0064ff9b0000000000000000"):  # NAT64 64:ff9b::/96
        return ipaddress.IPv4Address(packed[12:])
    if packed[:12] == b"\x00" * 12 and packed[12:] != b"\x00\x00\x00\x00":  # IPv4-compatible ::a.b.c.d (deprecated)
        return ipaddress.IPv4Address(packed[12:])
    return None


def blocked_reason(ip: IP, extra: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = ()) -> Optional[str]:
    """Why an address may not be called, or ``None`` when it is an ordinary public address."""
    if isinstance(ip, ipaddress.IPv6Address):
        v4 = _embedded_v4(ip)
        if v4 is not None:
            inner = blocked_reason(v4, extra)
            return f"an IPv6 address that contains {inner}" if inner else None
    if str(ip) in METADATA_ADDRESSES:
        return "a cloud metadata address"
    if ip.is_loopback:
        return "a loopback address"
    if ip.is_link_local:
        return "a link-local address"
    if ip.is_private or any(ip in n for n in _EXTRA_NETWORKS):
        return "a private or reserved address"
    if ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return "a reserved address"
    if any(ip in n for n in extra):
        return "an address on the platform's deny-list"
    if not ip.is_global:
        return "an address that is not on the public internet"
    return None


@dataclass(frozen=True)
class Resolved:
    host: str
    ip: str
    port: int
    all_ips: tuple[str, ...] = field(default_factory=tuple)


class Resolver(Protocol):
    async def resolve(self, host: str, port: int) -> list[str]:
        """All addresses (text) the name resolves to."""


class SystemResolver:
    """The operating system's resolver, off the event loop."""

    async def resolve(self, host: str, port: int) -> list[str]:
        loop = asyncio.get_running_loop()
        infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        seen: list[str] = []
        for fam, _t, _p, _c, sa in infos:
            if fam in (socket.AF_INET, socket.AF_INET6) and sa[0] not in seen:
                seen.append(sa[0].split("%")[0])
        return seen


def parse_deny(spec: Optional[str]) -> tuple[tuple[str, ...], tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]]:
    """``"a.example.org,*.corp.example.org,203.0.113.0/24"`` -> (host patterns, networks). A bad entry is ignored."""
    hosts: list[str] = []
    nets: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for raw in (spec or "").split(","):
        item = raw.strip().lower()
        if not item:
            continue
        try:
            nets.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            hosts.append(item)
    return tuple(hosts), tuple(nets)


def host_denied(host: str, patterns: tuple[str, ...]) -> bool:
    h = host.lower().rstrip(".")
    return any((h == p) or (p.startswith("*.") and h.endswith(p[1:])) for p in patterns)


async def check_destination(host: str, port: int, resolver: Resolver, *, deny_extra: Optional[str] = None) -> Resolved:
    """Resolve ``host`` and refuse unless EVERY address it resolves to is an ordinary public one. Returns the address to connect to.

    Raises ``NetworkRefused`` for a refused destination and for a name that does not resolve (a message that does not reveal which internal
    address a name pointed at)."""
    patterns, nets = parse_deny(deny_extra)
    if host_denied(host, patterns):
        raise NetworkRefused("this host is on the platform's deny-list")
    try:
        literal = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        literal = None
    if literal is not None:  # an address written as the host: never allowed (the definition refuses it at save; this is the second lock)
        raise NetworkRefused("an IP address cannot be called directly; use the service's domain name")
    try:
        addrs = await resolver.resolve(host, port)
    except NetworkRefused:
        raise
    except Exception:  # noqa: BLE001 - any resolver failure is "cannot resolve"
        raise NetworkRefused("the host name could not be resolved") from None
    if not addrs:
        raise NetworkRefused("the host name could not be resolved")
    parsed: list[IP] = []
    for a in addrs:
        try:
            parsed.append(ipaddress.ip_address(a))
        except ValueError:
            raise NetworkRefused("the host name resolved to something that is not an address") from None
    for ip in parsed:
        why = blocked_reason(ip, nets)
        if why:
            raise NetworkRefused("the host resolves to " + why.split(" that contains ")[0] + " and cannot be called")
    # connect to the first address that was checked (all of them are public); IPv4 first for the widest reach
    ordered = sorted(parsed, key=lambda x: x.version)
    return Resolved(host=host.lower().rstrip("."), ip=str(ordered[0]), port=port, all_ips=tuple(str(x) for x in ordered))
