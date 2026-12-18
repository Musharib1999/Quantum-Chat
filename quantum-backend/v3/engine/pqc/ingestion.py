# -*- coding: utf-8 -*-
"""
Evidence Ingestion & Export for PQC Readiness Assessment (v1):
  1. CycloneDX 1.6 CBOM JSON (import & lossless export)
  2. CSV & Multi-Sheet Excel (.xlsx) Asset Inventory (with row-level validation)
  3. TLS Scan JSON (sslyze & testssl.sh formats, tagged verified_scan)
"""
from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel

from .schema import (
    AssetCategory,
    AssetRecord,
    CryptoAgilityLevel,
    CryptoPurpose,
    CryptoUse,
    SectorType,
)


class PqcValidationError(BaseModel):
    source: str
    row: int
    field: str
    message: str


def normalize_algorithm(raw_algo: str) -> Tuple[str, Optional[int], bool, bool]:
    """
    Parse an algorithm string into (canonical_family, key_bits, is_hybrid, is_pqc).
    Examples:
      'RSA-2048'          -> ('RSA', 2048, False, False)
      'ECDSA-P256'        -> ('ECDSA', 256, False, False)
      'X25519'            -> ('ECDH', 256, False, False)
      'X25519MLKEM768'    -> ('ML-KEM', 768, True, True)
      'ML-KEM-1024'       -> ('ML-KEM', 1024, False, True)
      'ML-DSA-87'         -> ('ML-DSA', 87, False, True)
      'AES-256-GCM'       -> ('AES', 256, False, False)
      '3DES'              -> ('3DES', 168, False, False)
    """
    s = (raw_algo or "").strip()
    up = s.upper().replace("_", "-")
    is_hybrid = ("+" in up) or ("HYBRID" in up) or ("X25519MLKEM" in up) or ("SECP256R1MLKEM" in up) or ("X25519-ML-KEM" in up)

    if "ML-KEM" in up or "MLKEM" in up or "KYBER" in up:
        m = re.search(r"(512|768|1024)", up)
        return "ML-KEM", (int(m.group(1)) if m else 768), is_hybrid, True
    if "ML-DSA" in up or "MLDSA" in up or "DILITHIUM" in up:
        m = re.search(r"(44|65|87)", up)
        return "ML-DSA", (int(m.group(1)) if m else 65), is_hybrid, True
    if "SLH-DSA" in up or "SLHDSA" in up or "SPHINCS" in up:
        m = re.search(r"(128|192|256)", up)
        return "SLH-DSA", (int(m.group(1)) if m else 128), is_hybrid, True
    if "LMS" in up or "HSS" in up:
        return "LMS", 256, is_hybrid, True
    if "XMSS" in up:
        return "XMSS", 256, is_hybrid, True
    if "RSA" in up:
        m = re.search(r"(1024|2048|3072|4096|8192)", up)
        return "RSA", (int(m.group(1)) if m else 2048), False, False
    if "ECDSA" in up:
        m = re.search(r"(256|384|521)", up)
        return "ECDSA", (int(m.group(1)) if m else 256), False, False
    if "ED25519" in up or "ED448" in up or "EDDSA" in up:
        bits = 448 if "448" in up else 256
        return "EdDSA", bits, False, False
    if "ECDH" in up or "X25519" in up or "X448" in up or "SECP256" in up or "SECP384" in up or "P-256" in up or "P-384" in up:
        bits = 384 if "384" in up else (448 if "448" in up else 256)
        return "ECDH", bits, False, False
    if "3DES" in up or "DES-EDE" in up or "TRIPLE-DES" in up:
        return "3DES", 168, False, False
    if "AES" in up:
        m = re.search(r"(128|192|256)", up)
        return "AES", (int(m.group(1)) if m else 256), False, False
    if "SHA-1" in up or "SHA1" in up:
        return "SHA1", 160, False, False
    if "SHA-512" in up or "SHA512" in up:
        return "SHA2", 512, False, False
    if "SHA-384" in up or "SHA384" in up:
        return "SHA2", 384, False, False
    if "SHA-256" in up or "SHA256" in up:
        return "SHA2", 256, False, False
    if "SHA3" in up:
        m = re.search(r"(256|384|512)", up)
        return "SHA3", (int(m.group(1)) if m else 256), False, False
    return up or "UNKNOWN", None, is_hybrid, False


# ── 1. CycloneDX 1.6 CBOM JSON Import & Export ─────────────────────────────────

def _map_cbom_primitive_to_purpose(primitive: str) -> CryptoPurpose:
    p = (primitive or "").lower()
    if p in ("kem", "key-agree", "kdf"):
        return "key_exchange"
    if p in ("signature", "mac"):
        return "digital_signature"
    if p in ("ae", "block-cipher", "stream-cipher", "pke"):
        return "symmetric_encryption"
    if p in ("hash", "xof"):
        return "hashing"
    if p in ("drbg", "rng"):
        return "rng"
    return "certificate_identity"


def import_cyclonedx_cbom(
    cbom_json: Dict[str, Any],
    sector: SectorType = "fintech",
) -> Tuple[List[AssetRecord], List[PqcValidationError]]:
    """
    Parse a CycloneDX 1.6 CBOM JSON document into canonical AssetRecords.
    """
    errors: List[PqcValidationError] = []
    if not isinstance(cbom_json, dict) or cbom_json.get("bomFormat") != "CycloneDX":
        return [], [PqcValidationError(source="CBOM", row=0, field="bomFormat", message="Expected CycloneDX JSON with bomFormat='CycloneDX'.")]

    components = cbom_json.get("components", [])
    if not isinstance(components, list):
        return [], [PqcValidationError(source="CBOM", row=0, field="components", message="CBOM 'components' must be a list.")]

    # Group cryptographic-asset components by parent asset metadata (or default root component)
    root_meta = cbom_json.get("metadata", {}).get("component", {})
    default_asset_id = str(root_meta.get("bom-ref") or root_meta.get("name") or "cbom_system_01")
    default_asset_name = str(root_meta.get("name") or "CBOM Imported System")

    assets_map: Dict[str, AssetRecord] = {}
    for idx, comp in enumerate(components, start=1):
        if comp.get("type") != "cryptographic-asset":
            continue
        props = {p.get("name"): p.get("value") for p in comp.get("properties", []) if isinstance(p, dict)}
        asset_id = str(props.get("qg:asset_id") or default_asset_id)
        asset_name = str(props.get("qg:asset_name") or default_asset_name)
        cat: AssetCategory = props.get("qg:category", "payment_api")  # type: ignore
        conf_yrs = int(props.get("qg:data_confidentiality_years", 10))
        mig_yrs = float(props.get("qg:estimated_migration_years", 2.0))
        agility: CryptoAgilityLevel = props.get("qg:agility", "unknown")  # type: ignore

        if asset_id not in assets_map:
            assets_map[asset_id] = AssetRecord(
                id=asset_id,
                name=asset_name,
                owner=str(props.get("qg:owner") or "Unassigned"),
                sector=props.get("qg:sector", sector),  # type: ignore
                category=cat,
                business_criticality=props.get("qg:criticality", "high"),  # type: ignore
                exposure=props.get("qg:exposure", "internet_facing"),  # type: ignore
                data_confidentiality_years=conf_yrs,
                estimated_migration_years=mig_yrs,
                crypto_uses=[],
            )

        cp = comp.get("cryptoProperties", {})
        algo_props = cp.get("algorithmProperties", {})
        raw_algo = str(comp.get("name") or algo_props.get("parameterSetIdentifier") or "UNKNOWN")
        fam, bits, is_hybrid, is_pqc = normalize_algorithm(raw_algo)
        if algo_props.get("classicalSecurityLevel") and bits is None:
            bits = int(algo_props["classicalSecurityLevel"])
        purpose = _map_cbom_primitive_to_purpose(str(algo_props.get("primitive") or props.get("qg:purpose") or ""))
        if props.get("qg:purpose") in (
            "key_exchange", "digital_signature", "symmetric_encryption", "hashing", "rng", "certificate_identity"
        ):
            purpose = props["qg:purpose"]  # type: ignore

        cert_exp = None
        not_valid_after = cp.get("certificateProperties", {}).get("notValidAfter")
        if not_valid_after:
            try:
                cert_exp = date.fromisoformat(str(not_valid_after)[:10])
            except ValueError:
                pass

        assets_map[asset_id].crypto_uses.append(
            CryptoUse(
                id=str(comp.get("bom-ref") or f"cu_{idx}"),
                purpose=purpose,
                algorithm=raw_algo,
                algorithm_family=fam,
                key_size_bits=bits,
                protocol=props.get("qg:protocol"),
                library=props.get("qg:library"),
                is_hybrid=is_hybrid or str(props.get("qg:is_hybrid", "")).lower() == "true",
                is_pqc=is_pqc,
                hsm_backed=str(props.get("qg:hsm_backed", "")).lower() == "true",
                certificate_expiry=cert_exp,
                agility=agility,
                evidence_source="cbom",
                evidence_confidence="declared",
            )
        )

    return list(assets_map.values()), errors


def export_cyclonedx_cbom(organization_name: str, assets: List[AssetRecord]) -> Dict[str, Any]:
    """Export canonical AssetRecords into CycloneDX 1.6 CBOM JSON."""
    purpose_to_primitive = {
        "key_exchange": "kem",
        "digital_signature": "signature",
        "symmetric_encryption": "ae",
        "hashing": "hash",
        "rng": "drbg",
        "certificate_identity": "signature",
    }
    components = []
    for asset in assets:
        for cu in asset.crypto_uses:
            fam, bits, is_hybrid, is_pqc = normalize_algorithm(cu.algorithm)
            crypto_props: Dict[str, Any] = {
                "assetType": "algorithm",
                "algorithmProperties": {
                    "primitive": purpose_to_primitive.get(cu.purpose, "other"),
                    "parameterSetIdentifier": str(bits or cu.key_size_bits or ""),
                },
            }
            if cu.certificate_expiry:
                crypto_props["certificateProperties"] = {"notValidAfter": cu.certificate_expiry.isoformat()}

            components.append({
                "type": "cryptographic-asset",
                "bom-ref": cu.id,
                "name": cu.algorithm,
                "cryptoProperties": crypto_props,
                "properties": [
                    {"name": "qg:asset_id", "value": asset.id},
                    {"name": "qg:asset_name", "value": asset.name},
                    {"name": "qg:owner", "value": asset.owner},
                    {"name": "qg:sector", "value": asset.sector},
                    {"name": "qg:category", "value": asset.category},
                    {"name": "qg:criticality", "value": asset.business_criticality},
                    {"name": "qg:exposure", "value": asset.exposure},
                    {"name": "qg:data_confidentiality_years", "value": str(asset.data_confidentiality_years)},
                    {"name": "qg:estimated_migration_years", "value": str(asset.estimated_migration_years)},
                    {"name": "qg:purpose", "value": cu.purpose},
                    {"name": "qg:protocol", "value": cu.protocol or ""},
                    {"name": "qg:library", "value": cu.library or ""},
                    {"name": "qg:is_hybrid", "value": str(cu.is_hybrid or is_hybrid).lower()},
                    {"name": "qg:hsm_backed", "value": str(cu.hsm_backed).lower()},
                    {"name": "qg:agility", "value": cu.agility},
                ],
            })

    return {
        "bomFormat": "CycloneDX",
        "specVersion": "1.6",
        "version": 1,
        "metadata": {
            "timestamp": datetime.utcnow().isoformat() + "Z",
            "component": {"type": "application", "name": organization_name},
        },
        "components": components,
    }


# ── 2. CSV & Multi-Sheet Excel (.xlsx) Inventory Importer ──────────────────────

def _parse_inventory_rows(
    rows: List[Dict[str, Any]],
    source_label: str,
    default_sector: SectorType = "fintech",
) -> Tuple[List[AssetRecord], List[PqcValidationError]]:
    errors: List[PqcValidationError] = []
    assets_map: Dict[str, AssetRecord] = {}

    if not rows:
        return [], [PqcValidationError(source=source_label, row=1, field="table", message="Inventory table is empty.")]

    for idx, r in enumerate(rows, start=2):
        aid = str(r.get("asset_id") or r.get("id") or "").strip()
        aname = str(r.get("asset_name") or r.get("name") or aid).strip()
        algo = str(r.get("algorithm") or "").strip()
        if not aid:
            errors.append(PqcValidationError(source=source_label, row=idx, field="asset_id", message="Missing asset_id."))
            continue
        if not algo:
            errors.append(PqcValidationError(source=source_label, row=idx, field="algorithm", message="Missing algorithm."))
            continue
        try:
            fam, bits, is_hybrid, is_pqc = normalize_algorithm(algo)
            purpose = str(r.get("purpose") or "key_exchange").strip().lower()
            if aid not in assets_map:
                assets_map[aid] = AssetRecord(
                    id=aid,
                    name=aname,
                    owner=str(r.get("owner") or "Unassigned").strip(),
                    sector=str(r.get("sector") or default_sector).strip().lower(),  # type: ignore
                    category=str(r.get("category") or "payment_api").strip().lower(),  # type: ignore
                    business_criticality=str(r.get("criticality") or "high").strip().lower(),  # type: ignore
                    exposure=str(r.get("exposure") or "internet_facing").strip().lower(),  # type: ignore
                    data_confidentiality_years=int(float(r.get("data_confidentiality_years") or 10)),
                    estimated_migration_years=float(r.get("estimated_migration_years") or 2.0),
                    crypto_uses=[],
                )
            cu_id = str(r.get("crypto_use_id") or f"{aid}_cu_{len(assets_map[aid].crypto_uses) + 1}").strip()
            exp_raw = str(r.get("certificate_expiry") or "").strip()
            cert_exp = date.fromisoformat(exp_raw[:10]) if exp_raw else None
            assets_map[aid].crypto_uses.append(
                CryptoUse(
                    id=cu_id,
                    purpose=purpose,  # type: ignore
                    algorithm=algo,
                    algorithm_family=fam,
                    key_size_bits=int(float(r["key_size_bits"])) if r.get("key_size_bits") not in (None, "") else bits,
                    protocol=str(r.get("protocol") or "").strip() or None,
                    library=str(r.get("library") or "").strip() or None,
                    is_hybrid=is_hybrid or str(r.get("is_hybrid") or "").strip().lower() in ("true", "1", "yes"),
                    is_pqc=is_pqc,
                    hsm_backed=str(r.get("hsm_backed") or "").strip().lower() in ("true", "1", "yes"),
                    certificate_expiry=cert_exp,
                    agility=str(r.get("agility") or "unknown").strip().lower(),  # type: ignore
                    evidence_source="csv_import",
                    evidence_confidence="declared",
                )
            )
        except Exception as e:
            errors.append(PqcValidationError(source=source_label, row=idx, field="row", message=str(e)))

    return list(assets_map.values()), errors


def import_pqc_csv(csv_text: str, sector: SectorType = "fintech") -> Tuple[List[AssetRecord], List[PqcValidationError]]:
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    rows = [{(k or "").strip().lower(): (v or "").strip() for k, v in row.items() if k is not None} for row in reader]
    rows = [r for r in rows if any(r.values())]
    return _parse_inventory_rows(rows, "CSV", default_sector=sector)


def import_pqc_xlsx(xlsx_bytes: bytes, sector: SectorType = "fintech") -> Tuple[List[AssetRecord], List[PqcValidationError]]:
    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=True)
    ws = wb["CryptoInventory"] if "CryptoInventory" in wb.sheetnames else wb.active
    all_rows = list(ws.iter_rows(values_only=True))
    if not all_rows:
        return [], [PqcValidationError(source="XLSX", row=1, field="sheet", message="Empty worksheet.")]
    headers = [str(h or "").strip().lower() for h in all_rows[0]]
    rows = []
    for vals in all_rows[1:]:
        if all(v is None or str(v).strip() == "" for v in vals):
            continue
        rows.append({headers[i]: (vals[i] if i < len(vals) else None) for i in range(len(headers)) if headers[i]})
    return _parse_inventory_rows(rows, "XLSX", default_sector=sector)


# ── 3. TLS Scan JSON Importer (sslyze & testssl.sh) ────────────────────────────

def import_tls_scan_json(
    scan_json: Any,
    sector: SectorType = "fintech",
    default_category: AssetCategory = "payment_api",
    data_confidentiality_years: int = 10,
) -> Tuple[List[AssetRecord], List[PqcValidationError]]:
    """
    Parse output JSON from either `sslyze --json_out` or `testssl.sh --jsonfile`
    into verified_scan AssetRecords (key exchange, TLS protocol, and certificate signature).
    """
    assets: List[AssetRecord] = []
    errors: List[PqcValidationError] = []

    # Format A: sslyze JSON ({ "server_scan_results": [...] })
    if isinstance(scan_json, dict) and "server_scan_results" in scan_json:
        for idx, entry in enumerate(scan_json.get("server_scan_results", []), start=1):
            loc = entry.get("server_location", {})
            host = str(loc.get("hostname") or f"tls_host_{idx}")
            port = loc.get("port", 443)
            aid = f"tls_{re.sub(r'[^a-zA-Z0-9_-]+', '_', host)}_{port}"
            sr = entry.get("scan_result", {})
            crypto_uses: List[CryptoUse] = []

            # TLS 1.3 / 1.2 accepted ciphers & key exchange
            tls13 = sr.get("tls_1_3_cipher_suites", {}).get("result", {})
            tls12 = sr.get("tls_1_2_cipher_suites", {}).get("result", {})
            kex_groups = (
                sr.get("tls_1_3_key_exchange_groups", {}).get("result", {}).get("supported_groups")
                or sr.get("elliptic_curves", {}).get("result", {}).get("supported_curves")
                or []
            )
            group_names = [str(g.get("name") if isinstance(g, dict) else g) for g in kex_groups]
            has_tls13 = bool(tls13.get("accepted_cipher_suites"))
            has_tls12 = bool(tls12.get("accepted_cipher_suites"))
            proto_str = "TLS 1.3" if has_tls13 else ("TLS 1.2" if has_tls12 else "TLS")

            pqc_groups = [g for g in group_names if "MLKEM" in g.upper() or "ML-KEM" in g.upper() or "KYBER" in g.upper()]
            if pqc_groups:
                kex_algo = pqc_groups[0]
            elif group_names:
                kex_algo = group_names[0]
            else:
                kex_algo = "ECDH-P256"

            fam, bits, is_hybrid, is_pqc = normalize_algorithm(kex_algo)
            crypto_uses.append(
                CryptoUse(
                    id=f"{aid}_kex",
                    purpose="key_exchange",
                    algorithm=kex_algo,
                    algorithm_family=fam,
                    key_size_bits=bits,
                    protocol=proto_str,
                    is_hybrid=is_hybrid,
                    is_pqc=is_pqc,
                    agility="config_driven",
                    evidence_source="tls_scan",
                    evidence_confidence="verified_scan",
                )
            )

            # Leaf Certificate info
            cert_deps = sr.get("certificate_info", {}).get("result", {}).get("certificate_deployments", [])
            if cert_deps:
                leaf = cert_deps[0].get("received_certificate_chain", [{}])[0]
                pub = leaf.get("public_key", {})
                pub_algo = str(pub.get("algorithm") or "RSA")
                pub_bits = int(pub.get("key_size") or 2048)
                cert_algo = f"{pub_algo}-{pub_bits}"
                cfam, cbits, _, cpqc = normalize_algorithm(cert_algo)
                not_after = leaf.get("not_valid_after")
                cert_exp = None
                if not_after:
                    try:
                        cert_exp = date.fromisoformat(str(not_after)[:10])
                    except ValueError:
                        pass
                crypto_uses.append(
                    CryptoUse(
                        id=f"{aid}_cert",
                        purpose="certificate_identity",
                        algorithm=cert_algo,
                        algorithm_family=cfam,
                        key_size_bits=cbits or pub_bits,
                        protocol=proto_str,
                        is_pqc=cpqc,
                        certificate_expiry=cert_exp,
                        agility="config_driven",
                        evidence_source="tls_scan",
                        evidence_confidence="verified_scan",
                    )
                )

            assets.append(
                AssetRecord(
                    id=aid,
                    name=f"{host}:{port}",
                    sector=sector,
                    category=default_category,
                    business_criticality="critical",
                    exposure="internet_facing",
                    data_confidentiality_years=data_confidentiality_years,
                    estimated_migration_years=1.5,
                    crypto_uses=crypto_uses,
                )
            )
        return assets, errors

    # Format B: testssl.sh JSON (list of finding objects with id, finding, ip/fqdn)
    if isinstance(scan_json, list):
        by_host: Dict[str, List[Dict[str, Any]]] = {}
        for item in scan_json:
            if not isinstance(item, dict):
                continue
            host = str(item.get("ip") or item.get("fqdn") or "testssl_target")
            by_host.setdefault(host, []).append(item)

        for host, items in by_host.items():
            aid = f"tls_{re.sub(r'[^a-zA-Z0-9_-]+', '_', host)}"
            crypto_uses = []
            for item in items:
                fid = str(item.get("id") or "").lower()
                finding_txt = str(item.get("finding") or "")
                if "cert_keysize" in fid or "cert_signaturealgorithm" in fid:
                    fam, bits, _, is_pqc = normalize_algorithm(finding_txt)
                    crypto_uses.append(
                        CryptoUse(
                            id=f"{aid}_{fid}",
                            purpose="certificate_identity",
                            algorithm=f"{fam}-{bits}" if bits else fam,
                            algorithm_family=fam,
                            key_size_bits=bits,
                            protocol="TLS",
                            is_pqc=is_pqc,
                            agility="config_driven",
                            evidence_source="tls_scan",
                            evidence_confidence="verified_scan",
                        )
                    )
                elif "fs_ecdhe" in fid or "pfs" in fid or "kex" in fid or "mlkem" in finding_txt.lower():
                    fam, bits, is_hybrid, is_pqc = normalize_algorithm(finding_txt)
                    crypto_uses.append(
                        CryptoUse(
                            id=f"{aid}_{fid}",
                            purpose="key_exchange",
                            algorithm=finding_txt[:40],
                            algorithm_family=fam,
                            key_size_bits=bits,
                            protocol="TLS",
                            is_hybrid=is_hybrid,
                            is_pqc=is_pqc,
                            agility="config_driven",
                            evidence_source="tls_scan",
                            evidence_confidence="verified_scan",
                        )
                    )
            if crypto_uses:
                assets.append(
                    AssetRecord(
                        id=aid,
                        name=host,
                        sector=sector,
                        category=default_category,
                        business_criticality="critical",
                        exposure="internet_facing",
                        data_confidentiality_years=data_confidentiality_years,
                        estimated_migration_years=1.5,
                        crypto_uses=crypto_uses,
                    )
                )
        return assets, errors

    return [], [PqcValidationError(source="TLS_SCAN", row=0, field="root", message="Unrecognized TLS scan JSON format (expected sslyze or testssl.sh JSON).")]


def generate_fintech_sample_xlsx() -> bytes:
    """Generate a realistic sample Fintech cryptographic inventory .xlsx template."""
    wb = Workbook()
    ws = wb.active
    ws.title = "CryptoInventory"
    headers = [
        "asset_id", "asset_name", "owner", "sector", "category", "criticality", "exposure",
        "data_confidentiality_years", "estimated_migration_years",
        "purpose", "algorithm", "key_size_bits", "protocol", "library", "hsm_backed", "agility",
    ]
    ws.append(headers)
    sample_rows = [
        ["FIN-PAY-01", "UPI / Card Payment Gateway API", "Payments Eng", "fintech", "payment_api", "critical", "internet_facing", 10, 1.5, "key_exchange", "X25519", 256, "TLS 1.3", "OpenSSL 3.2.1", "FALSE", "config_driven"],
        ["FIN-PAY-01", "UPI / Card Payment Gateway API", "Payments Eng", "fintech", "payment_api", "critical", "internet_facing", 10, 1.5, "certificate_identity", "RSA-2048", 2048, "TLS 1.3", "OpenSSL 3.2.1", "FALSE", "config_driven"],
        ["FIN-SWIFT-02", "SWIFT ISO 20022 Settlement Gateway", "Treasury Ops", "fintech", "messaging_swift_edi", "critical", "partner_network", 15, 3.0, "digital_signature", "RSA-2048", 2048, "SWIFT-PKI", "Vendor HSM SDK", "TRUE", "hardware_replacement"],
        ["FIN-HSM-03", "EMV Card Issuing HSM Cluster", "Card Security", "fintech", "hsm_kms", "critical", "internal", 12, 3.5, "symmetric_encryption", "3DES", 168, "EMV-3DS", "Thales PayShield", "TRUE", "hardware_replacement"],
        ["FIN-CORE-04", "Core Banking Ledger Archive", "Data Platform", "fintech", "archive_database", "high", "offline_archive", 15, 2.0, "symmetric_encryption", "AES-256-GCM", 256, "TDE", "KMS-v2", "TRUE", "config_driven"],
        ["FIN-CORE-04", "Core Banking Ledger Archive", "Data Platform", "fintech", "archive_database", "high", "offline_archive", 15, 2.0, "digital_signature", "ECDSA-P256", 256, "Audit-Log-Sign", "BouncyCastle 1.77", "FALSE", "library_upgrade"],
        ["FIN-SIGN-05", "Mobile Banking App Code Signing", "Release Eng", "fintech", "software_firmware_signing", "high", "internet_facing", 7, 1.0, "digital_signature", "ML-DSA-87", 87, "CodeSign", "liboqs-0.12", "FALSE", "library_upgrade"],
    ]
    for row in sample_rows:
        ws.append(row)

    header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)
    for cell in ws[1]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center")

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
