for firewall in iptables ip6tables; do
  "$firewall" -P INPUT DROP
  "$firewall" -P OUTPUT DROP
  "$firewall" -A INPUT -i lo -j ACCEPT
  "$firewall" -A OUTPUT -o lo -j ACCEPT
  "$firewall" -A INPUT -m conntrack --ctstate ESTABLISHED -j ACCEPT
done
# Docker's embedded DNS listens on loopback. Reject it before NAT translates the port.
iptables -t raw -A OUTPUT -d 127.0.0.11 -j DROP
iptables -A OUTPUT -d "$gateway" -p tcp --dport 3128 -j ACCEPT

