"""
Deterministic NVIDIA CUDA-Q (QAOA) Backend Compiler.

Converts the compiled AutoQUBO IR (Q matrix, offset, variable_map) into an exact
Pauli-Z Ising SpinOperator Hamiltonian using x_i = (1 - Z_i) / 2 and emits a
self-contained, runnable CUDA-Q QAOA Python script (`cudaq_qaoa.py`).

Honest hardware-fit guidance:
  - <= 20 qubits : runnable on CPU (`qpp-cpu`) or NVIDIA GPU (`nvidia`)
  - 21-30 qubits : requires NVIDIA GPU statevector (`nvidia`) or tensornet
  - > 30 qubits  : export for HPC / tensor-network / physical gate QPU
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple


def qubo_to_ising(
    Q: Any,
    n_vars: int,
    offset: float = 0.0,
) -> Tuple[Dict[int, float], Dict[Tuple[int, int], float], float]:
    """
    Exact algebraic QUBO -> Ising conversion using x_i = (1 - Z_i) / 2.

    Given E(x) = sum_i Q_ii x_i + sum_{i<j} (Q_ij + Q_ji) x_i x_j + offset,
    returns (h, J, ising_offset) such that for every bitstring x in {0,1}^n
    with z_i = 1 - 2*x_i in {+1, -1}:
        ising_offset + sum_i h_i * z_i + sum_{i<j} J_ij * z_i * z_j == E(x).
    """
    upper: Dict[Tuple[int, int], float] = {}

    if hasattr(Q, "tocoo"):
        coo = Q.tocoo()
        for r, c, v in zip(coo.row.tolist(), coo.col.tolist(), coo.data.tolist()):
            fv = float(v)
            if abs(fv) < 1e-12:
                continue
            i, j = (int(r), int(c)) if r <= c else (int(c), int(r))
            upper[(i, j)] = upper.get((i, j), 0.0) + fv
    elif isinstance(Q, dict):
        for (r, c), v in Q.items():
            fv = float(v)
            if abs(fv) < 1e-12:
                continue
            i, j = (int(r), int(c)) if int(r) <= int(c) else (int(c), int(r))
            upper[(i, j)] = upper.get((i, j), 0.0) + fv
    else:
        # Dense numpy array or nested list
        for r in range(n_vars):
            row = Q[r]
            for c in range(n_vars):
                fv = float(row[c])
                if abs(fv) < 1e-12:
                    continue
                i, j = (r, c) if r <= c else (c, r)
                upper[(i, j)] = upper.get((i, j), 0.0) + fv

    h: Dict[int, float] = {}
    J: Dict[Tuple[int, int], float] = {}
    ising_offset = float(offset or 0.0)

    for (i, j), q in upper.items():
        if abs(q) < 1e-12:
            continue
        if i == j:
            # q * x_i = q/2 - (q/2) * Z_i
            ising_offset += q * 0.5
            h[i] = h.get(i, 0.0) - q * 0.5
        else:
            # q * x_i * x_j = q/4 - (q/4)*Z_i - (q/4)*Z_j + (q/4)*Z_i*Z_j
            ising_offset += q * 0.25
            h[i] = h.get(i, 0.0) - q * 0.25
            h[j] = h.get(j, 0.0) - q * 0.25
            J[(i, j)] = J.get((i, j), 0.0) + q * 0.25

    h = {k: round(v, 8) for k, v in sorted(h.items()) if abs(v) > 1e-10}
    J = {k: round(v, 8) for k, v in sorted(J.items()) if abs(v) > 1e-10}
    ising_offset = round(ising_offset, 8)
    return h, J, ising_offset


def compile_ir_to_cudaq_code(
    ir: Any,
    penalty_weight: Optional[float] = None,
    layers: int = 2,
    shots: int = 2000,
) -> str:
    """Emit a self-contained, runnable NVIDIA CUDA-Q QAOA script from AutoQUBO IR."""
    if ir is None or getattr(ir, "Q", None) is None:
        return ""

    names: List[str] = list(ir.variable_map.all_vars)
    n_qubits = len(names)
    if n_qubits == 0:
        return ""

    raw_offset = float(getattr(ir, "offset", 0.0) or 0.0)
    h, J, ising_offset = qubo_to_ising(ir.Q, n_qubits, raw_offset)

    h_indices = list(h.keys())
    h_coeffs = [h[i] for i in h_indices]
    j_u = [u for (u, _v) in J.keys()]
    j_v = [v for (_u, v) in J.keys()]
    j_coeffs = [J[(u, v)] for (u, v) in J.keys()]

    target_note = (
        "Runnable on CPU (qpp-cpu) or NVIDIA GPU (nvidia)"
        if n_qubits <= 20
        else "Requires NVIDIA GPU statevector (nvidia) or tensornet"
        if n_qubits <= 30
        else "Exceeds single-GPU statevector memory — target tensornet / HPC / physical gate QPU"
    )
    lam_comment = f" (QUBO penalty λ = {penalty_weight})" if penalty_weight is not None else ""

    lines: List[str] = [
        f"# ── NVIDIA CUDA-Q Gate-Based QAOA Solver{lam_comment} ──",
        f"# Qubits: {n_qubits}  |  Linear Z terms: {len(h)}  |  ZZ couplings: {len(J)}",
        f"# Hardware fit: {target_note}",
        "# Install on Linux / NVIDIA GPU: pip install cudaq scipy numpy",
        "import time",
        "import numpy as np",
        "from scipy.optimize import minimize",
        "import cudaq",
        "from cudaq import spin",
        "",
        f"variable_map = {names!r}",
        f"n_qubits = {n_qubits}",
        f"n_layers = {layers}",
        f"shots_count = {shots}",
        "",
        "# Exact Ising Hamiltonian from QUBO via x_i = (1 - Z_i) / 2",
        f"ising_offset = {ising_offset!r}",
        f"h_indices = {h_indices!r}",
        f"h_coeffs = {h_coeffs!r}",
        f"j_u = {j_u!r}",
        f"j_v = {j_v!r}",
        f"j_coeffs = {j_coeffs!r}",
        "",
        "def select_target():",
        "    # Prefer NVIDIA GPU statevector when available, fallback to CPU qpp-cpu",
        "    if cudaq.num_available_gpus() > 0:",
        "        cudaq.set_target('nvidia')",
        "        return 'nvidia'",
        "    cudaq.set_target('qpp-cpu')",
        "    return 'qpp-cpu'",
        "",
        "def build_hamiltonian():",
        "    H = ising_offset * spin.i(0)",
        "    for i, c in zip(h_indices, h_coeffs):",
        "        H += c * spin.z(i)",
        "    for u, v, c in zip(j_u, j_v, j_coeffs):",
        "        H += c * spin.z(u) * spin.z(v)",
        "    return H",
        "",
        "def eval_bitstring_energy(bitstring: str) -> float:",
        "    z = [1.0 - 2.0 * int(b) for b in bitstring]",
        "    e = ising_offset",
        "    for i, c in zip(h_indices, h_coeffs):",
        "        e += c * z[i]",
        "    for u, v, c in zip(j_u, j_v, j_coeffs):",
        "        e += c * z[u] * z[v]",
        "    return e",
        "",
        "@cudaq.kernel",
        "def qaoa_circuit(",
        "    qubit_count: int,",
        "    layer_count: int,",
        "    thetas: list[float],",
        "    h_idx: list[int],",
        "    h_val: list[float],",
        "    ju: list[int],",
        "    jv: list[int],",
        "    j_val: list[float],",
        "):",
        "    q = cudaq.qvector(qubit_count)",
        "    h(q)",
        "    for layer in range(layer_count):",
        "        gamma = thetas[layer]",
        "        beta = thetas[layer_count + layer]",
        "        # Problem cost unitary exp(-i * gamma * H_C)",
        "        for k in range(len(h_idx)):",
        "            rz(2.0 * gamma * h_val[k], q[h_idx[k]])",
        "        for k in range(len(ju)):",
        "            x.ctrl(q[ju[k]], q[jv[k]])",
        "            rz(2.0 * gamma * j_val[k], q[jv[k]])",
        "            x.ctrl(q[ju[k]], q[jv[k]])",
        "        # Transverse-field mixer unitary exp(-i * beta * sum X_i)",
        "        for i in range(qubit_count):",
        "            rx(2.0 * beta, q[i])",
        "",
        "def solve_cudaq_qaoa():",
        "    t0 = time.perf_counter()",
        "    target = select_target()",
        "    if target == 'qpp-cpu' and n_qubits > 20:",
        "        print(f'[CUDA-Q] Warning: {n_qubits} qubits exceeds CPU statevector limit (20). Run on an NVIDIA GPU target.')",
        "    H = build_hamiltonian()",
        "    init_params = [0.25] * (2 * n_layers)",
        "",
        "    def cost(params):",
        "        return cudaq.observe(",
        "            qaoa_circuit,",
        "            H,",
        "            n_qubits,",
        "            n_layers,",
        "            list(params),",
        "            h_indices,",
        "            h_coeffs,",
        "            j_u,",
        "            j_v,",
        "            j_coeffs,",
        "        ).expectation()",
        "",
        "    opt = minimize(cost, init_params, method='COBYLA', options={'maxiter': 80})",
        "    counts = cudaq.sample(",
        "        qaoa_circuit,",
        "        n_qubits,",
        "        n_layers,",
        "        list(opt.x),",
        "        h_indices,",
        "        h_coeffs,",
        "        j_u,",
        "        j_v,",
        "        j_coeffs,",
        "        shots_count=shots_count,",
        "    )",
        "    best_bs = min(counts, key=eval_bitstring_energy)",
        "    best_energy = eval_bitstring_energy(best_bs)",
        "    elapsed_ms = (time.perf_counter() - t0) * 1000.0",
        "    selected = [variable_map[i] for i, b in enumerate(best_bs) if b == '1']",
        "    print(f'NVIDIA CUDA-Q Target : {target} ({elapsed_ms:.1f} ms)')",
        "    print(f'QAOA Best Energy     : {best_energy:.4f}')",
        "    print(f'Selected Variables   : {selected}')",
        "",
        "if __name__ == '__main__':",
        "    solve_cudaq_qaoa()",
    ]
    return "\n".join(lines)
