FROM kator-gate2-harness:phase0

USER root
RUN apt-get update && apt-get install -y --no-install-recommends iptables util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 address-policy.mjs egress-gateway.mjs network-controls.mjs gateway-entrypoint.sh provider-entrypoint.sh provider-firewall.sh provider-fixture.mjs /opt/kator-gate3-harness/
USER root
ENTRYPOINT ["sh", "/opt/kator-gate3-harness/gateway-entrypoint.sh"]
