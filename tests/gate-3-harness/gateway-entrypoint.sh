#!/bin/sh
set -eu

: "${KATOR_CLIENT_SUBNET:?client subnet required}"
: "${KATOR_EGRESS_IPV4:?public destination IPs required}"

iptables -P INPUT DROP
iptables -P OUTPUT DROP
ip6tables -P INPUT DROP
ip6tables -P OUTPUT DROP
iptables -A INPUT -i lo -j ACCEPT
iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A INPUT -p tcp -s "$KATOR_CLIENT_SUBNET" --dport 3128 -j ACCEPT
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
for ip in $(printf '%s' "$KATOR_EGRESS_IPV4" | tr ',' ' '); do
  iptables -A OUTPUT -p tcp -d "$ip" --dport 443 -j ACCEPT
done
ip6tables -A INPUT -i lo -j ACCEPT
ip6tables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
ip6tables -A OUTPUT -o lo -j ACCEPT
ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

exec setpriv --bounding-set=-all,+setuid,+setgid --inh-caps=-all --ambient-caps=-all --reuid=10001 --regid=10001 --clear-groups node /opt/kator-gate3-harness/egress-gateway.mjs
