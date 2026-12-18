"""
OptiOS Web Backend Gateway — FastAPI Server
Exposes route gateways and proxies computational/AI jobs to the Quantum AI Engine.
"""
import os
import sys
import time
import httpx
import json
from contextlib import asynccontextmanager
from starlette.requests import Request
from starlette.responses import JSONResponse
from fastapi import FastAPI, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator
from typing import Optional, Union, Dict, Any, List

try:
    from gateway_security.service_auth import (
        verify_token,
        AuthConfig,
        AuthError,
        is_public_path,
        HEADER_NAME as AUTH_HEADER_NAME,
    )
    from gateway_security.quota_manager import quota_manager
except ImportError:
    from v3.api.gateway_security.service_auth import (
        verify_token,
        AuthConfig,
        AuthError,
        is_public_path,
        HEADER_NAME as AUTH_HEADER_NAME,
    )
    from v3.api.gateway_security.quota_manager import quota_manager

# Add parent directory to path so config imports resolve properly
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import config
# =========================================================================
# DATABASE / LOGGING SETUP
# =========================================================================
import motor.motor_asyncio
from datetime import datetime

MONGODB_URI = os.environ.get("MONGODB_URI", "")
db_client = None
db = None

if MONGODB_URI:
    try:
        db_client = motor.motor_asyncio.AsyncIOMotorClient(MONGODB_URI)
        try:
            db = db_client.get_default_database()
        except Exception:
            db = db_client["quantum_guru"]
        if db is None:
            db = db_client["quantum_guru"]
        print(f"[Gateway DB] Connected to MongoDB Atlas successfully (database: {db.name})")
    except Exception as e:
        print(f"[Gateway DB] MongoDB connection failed: {e}")

async def write_system_log(log_type: str, user_id: Optional[str], message: str, metadata: dict):
    if db is not None:
        try:
            log_doc = {
                "service": "backend",
                "logType": log_type,
                "userId": user_id,
                "message": message,
                "metadata": metadata,
                "timestamp": datetime.utcnow()
            }
            await db["systemlogs"].insert_one(log_doc)
        except Exception as e:
            print(f"[Gateway Logger] Error writing system log: {e}")


# =========================================================================
# CONCURRENCY CONFIG
# =========================================================================
import asyncio as _asyncio

# Limits simultaneous optimization pipeline executions to prevent RunPod
# VRAM saturation. Tune via MAX_PIPELINE_SLOTS env var.
# A100 80GB (FP8): 8 slots. A100 40GB (FP8): 4 slots. L40S: 3 slots.
_MAX_SLOTS = int(os.environ.get("MAX_PIPELINE_SLOTS", "4"))
pipeline_semaphore = _asyncio.Semaphore(_MAX_SLOTS)

# Engine URL for internal proxying
ENGINE_URL = os.environ.get("QUANTUM_ENGINE_URL", "http://127.0.0.1:8003")

# Ensure backend root and v3 are in sys.path for direct engine resolution
_backend_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _backend_root not in sys.path:
    sys.path.insert(0, _backend_root)
_v3_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _v3_root not in sys.path:
    sys.path.insert(0, _v3_root)

engine_app = None
try:
    from v3.engine.app import app as engine_app
    print("[Gateway] Successfully loaded engine_app from v3.engine.app")
except Exception as e1:
    try:
        from engine.app import app as engine_app
        print("[Gateway] Successfully loaded engine_app from engine.app")
    except Exception as e2:
        print(f"[Gateway CRITICAL] Could not import engine_app: error1={e1}, error2={e2}")
        engine_app = None

def get_engine_client(timeout: float = 180.0) -> httpx.AsyncClient:
    """
    Returns an httpx.AsyncClient for communicating with the Quantum AI Engine.
    When engine_app is loaded in-process, uses httpx.ASGITransport(app=engine_app)
    with base_url="http://engine" for zero-latency, zero-socket in-memory dispatch.
    Otherwise connects via HTTP to the remote QUANTUM_ENGINE_URL.
    """
    if engine_app is not None:
        transport = httpx.ASGITransport(app=engine_app)
        return httpx.AsyncClient(
            transport=transport,
            base_url="http://engine",
            timeout=httpx.Timeout(timeout, connect=10.0)
        )
    return httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=10.0))

def _engine_url(path: str) -> str:
    """
    Resolves the request path or URL for engine proxying.
    If engine_app is loaded in-process, returns relative path so ASGITransport dispatches immediately.
    Otherwise prepends remote ENGINE_URL.
    """
    p = path if path.startswith("/") else f"/{path}"
    if engine_app is not None:
        return p
    return f"{ENGINE_URL.rstrip('/')}{p}"

# =========================================================================
# SHARED CONNECTION POOL & LIFESPAN
# =========================================================================
_shared_client: Optional[httpx.AsyncClient] = None

def get_http_client() -> httpx.AsyncClient:
    global _shared_client
    if _shared_client is None or _shared_client.is_closed:
        _shared_client = httpx.AsyncClient(
            timeout=httpx.Timeout(180.0, connect=10.0),
            limits=httpx.Limits(max_keepalive_connections=25, max_connections=100)
        )
    return _shared_client

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Enforce gateway auth policy on startup (refuses to boot in ENV=production without GATEWAY_AUTH_ENFORCE=1 & secret)
    AuthConfig.from_env().validate()
    # Eagerly initialize connection pool on startup
    get_http_client()
    if db_client:
        quota_manager.set_db(db_client)
    yield
    global _shared_client
    if _shared_client and not _shared_client.is_closed:
        await _shared_client.aclose()

# =========================================================================
# APP SETUP
# =========================================================================
app = FastAPI(
    title="OptiOS API Gateway",
    description="Decoupled API gateway routing user requests to the local services.",
    version="2.0.0",
    lifespan=lifespan,
)

# CORS: restricted to known frontend origins.
# Add additional origins via ALLOWED_ORIGINS env var (comma-separated).
_default_origins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "https://optios.vercel.app",
    "https://quantumchat.quantumcomputers.guru",
]
_extra = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "").split(",") if o.strip()]
_allowed_origins = _default_origins + _extra

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def gateway_auth_and_quota_middleware(request: Request, call_next):
    # Public endpoints (health, root, CORS preflight) pass through unconditionally
    if is_public_path(request.url.path, request.method):
        return await call_next(request)

    auth_config = AuthConfig.from_env()
    if auth_config.enforce:
        token = request.headers.get(AUTH_HEADER_NAME)
        if not token:
            return JSONResponse(
                status_code=401,
                content={"detail": "Unauthorized: missing X-Gateway-Auth service token."}
            )
        try:
            identity = verify_token(token, auth_config.secrets)
            request.state.identity = identity
        except AuthError as e:
            return JSONResponse(
                status_code=401,
                content={"detail": f"Unauthorized: {e.message}"}
            )

    return await call_next(request)


# =========================================================================
# REQUEST / RESPONSE MODELS
# =========================================================================
class PipelineRequest(BaseModel):
    unstructured_problem: str = Field(..., min_length=1, max_length=5000)
    email: Optional[str] = None
    mode: Optional[str] = "auto"   # auto | cqm | qubo | ortools
    session_id: Optional[str] = None
    penalty_choice: Optional[Union[float, int]] = 3  # 1-6 preset or custom raw value
    penalty_lambda: Optional[float] = None
    cached_spec: Optional[Dict[str, Any]] = None


class PipelineResponse(BaseModel):
    parsed_math: str
    reasoning_trace: str
    knowledge_context: str
    final_code: str
    interpretation: str
    personality_response: str
    suggested_solver: str
    solver_rationale: str
    success: bool
    engine: str
    version: str


class AssistantChatRequest(BaseModel):
    message: str
    email: Optional[str] = None


class ChatRequest(BaseModel):
    message: str
    system_prompt: Optional[str] = "You are the Quantum Guru, an expert quantum computing assistant."
    email: Optional[str] = None

class AnalyzeRequest(BaseModel):
    unstructured_problem: str
    email: Optional[str] = None


class AnalyzeResponse(BaseModel):
    parsed_math: str
    reasoning_trace: str
    is_feasible: bool
    feasibility_note: Optional[str] = None
    suggested_solver: Optional[str] = None


class ExecutionRequest(BaseModel):
    code: str
    hardware_id: Optional[str] = None
    email: Optional[str] = None


class ExecutionResponse(BaseModel):
    output: str
    error: Optional[str] = None
    success: bool


class CodeGenRequest(BaseModel):
    unstructured_problem: str
    mode: Optional[str] = "auto"
    email: Optional[str] = None  # auto | cqm | qubo | ortools


class CodeGenResponse(BaseModel):
    suggested_solver: str         # "dwave" | "qiskit" | "ortools"
    final_code: str               # The executable python script block
    success: bool
    error_message: Optional[str] = None


class FinalizeRequest(BaseModel):
    unstructured_problem: str
    raw_results: Union[list, dict]
    email: Optional[str] = None  # Accepts simulator output array/object


class FinalizeResponse(BaseModel):
    final_interpretation: str     # Polished business insights explanation
    variables_assigned: dict      # E.g., {"route_A": 100, "route_B": 0}
    success: bool


# =========================================================================
# HEALTH + ROOT
# =========================================================================
@app.get("/")
def root():
    return {
        "status": "OptiOS API Gateway Running",
        "version": "2.0.0",
        "mode": config.get_mode(),
        "qwen_connected": bool(config.QWEN_BASE_URL),
        "llama_connected": bool(config.LLAMA_BASE_URL),
        "hf_repo": config.HF_REPO,
        "endpoints": {
            "pipeline": "/v3/pipeline",
            "finalize": "/v3/finalize",
            "health": "/v3/health",
            "v1_compat": "/enterprise/pipeline",
            "analyze": "/enterprise/analyze",
            "chat": "/assistant/chat",
            "execute": "/v2/execute"
        }
    }


@app.get("/health")
@app.get("/v3/health")
def health():
    return {
        "status": "ok",
        "qwen_base_url": config.QWEN_BASE_URL or "NOT SET",
        "llama_base_url": config.LLAMA_BASE_URL or "NOT SET",
        "runtime_mode": config.get_mode(),
        "engine_in_process": engine_app is not None,
        "engine_url": ENGINE_URL,
    }

@app.get("/v3/engine-diagnostic")
def engine_diagnostic():
    diag = {
        "engine_app_loaded": engine_app is not None,
        "engine_url": ENGINE_URL,
        "sys_path": sys.path[:6],
        "env_quantum_engine_url": os.environ.get("QUANTUM_ENGINE_URL"),
        "cwd": os.getcwd(),
        "version": "diag-v1",
    }
    if engine_app is None:
        try:
            from v3.engine.app import app as _
            diag["v3_engine_app"] = "SUCCESS"
        except Exception as ex:
            diag["v3_engine_app_err"] = f"{type(ex).__name__}: {ex}"
        try:
            from engine.app import app as _
            diag["engine_app"] = "SUCCESS"
        except Exception as ex:
            diag["engine_app_err"] = f"{type(ex).__name__}: {ex}"
    return diag


# =========================================================================
# SCENARIO 1 ─ Business Problem to Optimization Pipeline
# =========================================================================
@app.post("/v3/pipeline", response_model=CodeGenResponse)
async def run_pipeline_v2(request: CodeGenRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, "POST /v3/pipeline - Received optimization request", {"mode": request.mode})
    """
    Full OptiOS v2 pipeline. Proxies call to isolated Quantum AI Engine.
    """
    if not request.unstructured_problem or not request.unstructured_problem.strip():
        return CodeGenResponse(
            suggested_solver="none",
            final_code="",
            success=False,
            error_message="Problem statement cannot be empty."
        )

    try:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        async with get_engine_client(timeout=180.0) as client:
            res = await client.post(_engine_url("/engine/run"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            result = res.json()
        
        # Check if mathematically infeasible
        if not result.get("success", False):
            error_msg = result.get("reasoning_trace", "")
            if "[SYSTEM HALT]:" in error_msg:
                error_msg = error_msg.split("[SYSTEM HALT]:")[-1].strip()
            if not error_msg:
                error_msg = "Mathematical infeasibility detected."
                
            return CodeGenResponse(
                suggested_solver="none",
                final_code=result.get("final_code", ""),
                success=False,
                error_message=error_msg
            )
            
        decision = result.get("suggested_solver", "OR-Tools").lower()
        if "cqm" in decision or "qubo" in decision or "dwave" in decision:
            solver_mapped = "dwave"
        elif "qiskit" in decision:
            solver_mapped = "qiskit"
        else:
            solver_mapped = "ortools"
            
        return CodeGenResponse(
            suggested_solver=solver_mapped,
            final_code=result.get("final_code", ""),
            success=True,
            error_message=None
        )
    except Exception as e:
        return CodeGenResponse(
            suggested_solver="none",
            final_code="",
            success=False,
            error_message=f"Pipeline generation failed: {str(e)}"
        )


# =========================================================================
# RESULTS FINALIZE AND INTERPRETATION (POST /v3/finalize)
# =========================================================================
@app.post("/v3/finalize", response_model=FinalizeResponse)
async def finalize_results(request: FinalizeRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, "POST /v3/finalize - Received optimization finalize request", {})
    """
    Interpret simulator results in context of the original business problem.
    """
    if not request.unstructured_problem or not request.unstructured_problem.strip():
        return FinalizeResponse(
            final_interpretation="Problem description is empty.",
            variables_assigned={},
            success=False
        )
        
    try:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        async with get_engine_client(timeout=180.0) as client:
            res = await client.post(_engine_url("/engine/v3/finalize"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            data = res.json()
            
        return FinalizeResponse(
            final_interpretation=data.get("final_interpretation", ""),
            variables_assigned=data.get("variables_assigned", {}),
            success=data.get("success", False)
        )
    except Exception as e:
        return FinalizeResponse(
            final_interpretation=f"Error finalizing results: {str(e)}",
            variables_assigned={},
            success=False
        )


# =========================================================================
# NATIVE ASSISTANT CHAT RAG
# =========================================================================
@app.post("/assistant/chat")
async def assistant_chat(request: AssistantChatRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, f"POST /assistant/chat - RAG search: {request.message[:40]}...", {})
    """
    Query the local FAISS retriever in the AI Engine.
    """
    try:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        async with get_engine_client(timeout=30.0) as client:
            res = await client.post(_engine_url("/engine/assistant/chat"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            return res.json()
    except Exception as e:
        return {
            "response": f"❌ **Gateway Proxy Error**: {e}",
            "success": False,
            "score": 0.0
        }


@app.post("/v2/chat")
async def general_chat(request: ChatRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, f"POST /v2/chat - General chat: {request.message[:40]}...", {})
    """
    Proxy general chat to the AI Engine (client-supplied system_prompt is stripped server-side).
    """
    try:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        payload.pop("system_prompt", None)
        async with get_engine_client(timeout=60.0) as client:
            res = await client.post(_engine_url("/engine/v2/chat"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            return res.json()
    except Exception as e:
        return {
            "response": f"❌ **Gateway Proxy Error**: {e}",
            "success": False
        }

# =========================================================================
# V1 COMPATIBILITY ─ Optimization coach analyze endpoint
# =========================================================================
@app.post("/enterprise/analyze", response_model=AnalyzeResponse)
async def enterprise_analyze(request: AnalyzeRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, "POST /enterprise/analyze - Feasibility check request", {})
    """
    Extract math parameters and verify mathematical feasibility.
    Used by OptimizationCoach frontend.
    """
    if not request.unstructured_problem.strip():
        raise HTTPException(status_code=400, detail="Problem statement cannot be empty.")

    try:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        async with get_engine_client(timeout=60.0) as client:
            res = await client.post(_engine_url("/engine/enterprise/analyze"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            data = res.json()
            
        return AnalyzeResponse(
            parsed_math=data.get("parsed_math", ""),
            reasoning_trace=data.get("reasoning_trace", ""),
            is_feasible=data.get("is_feasible", True),
            feasibility_note=data.get("feasibility_note"),
            suggested_solver=data.get("suggested_solver", "OR-Tools"),
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# =========================================================================
# STREAMING PIPELINE (POST /v3/enterprise/pipeline/stream)
# =========================================================================
@app.post("/v3/enterprise/pipeline/stream")
async def run_pipeline_stream(request: PipelineRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, "POST /v3/enterprise/pipeline/stream - Started optimization stream", {"session_id": request.session_id})
    """
    Streamed pipeline execution. Proxies to the isolated Quantum AI Engine.
    Guarded by pipeline_semaphore to prevent VRAM exhaustion on RunPod.
    """
    async def event_generator():
        async with pipeline_semaphore:
            try:
                # Proxy the stream request to the engine
                payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
                async with get_engine_client(timeout=300.0) as client:
                    async with client.stream(
                        "POST", 
                        _engine_url("/engine/stream"), 
                        json=payload
                    ) as response:
                        if response.status_code != 200:
                            yield f"data: {json.dumps({'event': 'error', 'message': f'Engine error status {response.status_code}'})}\n\n"
                            return
                        async for line in response.aiter_lines():
                            if line:
                                yield f"{line}\n\n"
            except Exception as err:
                yield f"data: {json.dumps({'event': 'error', 'message': f'Gateway proxy failure: {str(err)}'})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
        }
    )


# V1 COMPATIBILITY ─ Same endpoint as main.py for zero frontend changes
# =========================================================================
@app.post("/enterprise/pipeline")
async def run_pipeline_v1_compat(request: PipelineRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, "POST /enterprise/pipeline - Received compat optimization request", {})
    """
    Backward-compatible v1 endpoint. Routes to the decoupled AI Engine internally.
    """
    async with pipeline_semaphore:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        async with get_engine_client(timeout=180.0) as client:
            res = await client.post(_engine_url("/engine/run"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            result = res.json()
            
    # Return v1-compatible format
    return {
        "latex_model": result.get("latex_model", ""),
        "parsed_math": result.get("parsed_math", ""),
        "reasoning_trace": result.get("reasoning_trace", ""),
        "final_code": result.get("final_code", ""),
        "success": result.get("success", False),
        "suggested_solver": result.get("suggested_solver", "OR-Tools"),
        "solver_rationale": result.get("solver_rationale", ""),
        "interpretation": result.get("interpretation", ""),
        "personality_response": result.get("personality_response", ""),
        "knowledge_context": result.get("knowledge_context", ""),
        "pattern": result.get("pattern", ""),
        "engine": "QuantumEngine-V5",
        "version": "5.0.0",
        "dcc": result.get("dcc", False),
        "optimization_stats": result.get("optimization_stats", {}),
        "solver_routing": result.get("solver_routing", {}),
        "qa_report": result.get("qa_report", {}),
        "compiler_metrics": result.get("compiler_metrics", {}),
        "q_matrix_preview": result.get("q_matrix_preview", ""),
    }


# =========================================================================
# CODE EXECUTION (POST /v2/execute)
# =========================================================================
@app.post("/v2/execute", response_model=ExecutionResponse)
async def execute_code(request: ExecutionRequest, background_tasks: BackgroundTasks):
    background_tasks.add_task(write_system_log, "api_request", request.email, "POST /v2/execute - Received sandbox code run request", {})
    """
    Execute Python solver code in the isolated engine.
    """
    if not request.code.strip():
        return ExecutionResponse(
            output="",
            error="No code provided for execution.",
            success=False
        )

    try:
        payload = request.model_dump() if hasattr(request, "model_dump") else request.dict()
        async with get_engine_client(timeout=90.0) as client:
            res = await client.post(_engine_url("/engine/v2/execute"), json=payload)
            if res.status_code != 200:
                raise HTTPException(status_code=res.status_code, detail=res.text)
            data = res.json()
            
        return ExecutionResponse(
            output=data.get("output", ""),
            error=data.get("error"),
            success=data.get("success", False)
        )
    except Exception as e:
        return ExecutionResponse(
            output="",
            error=f"Execution proxy failed: {str(e)}",
            success=False
        )



# =========================================================================
# DIRECT OPTIMIZATION MODEL PIPELINE GATEWAY
# =========================================================================
class DirectModelRequest(BaseModel):
    model_text: str = Field(..., min_length=10, max_length=200000)
    penalty_choice: Optional[int] = 3
    num_reads: Optional[int] = 5000
    email: Optional[str] = None
    session_id: Optional[str] = None
    run_solver: Optional[bool] = False

@app.post("/v3/direct-model/stream")
async def direct_model_stream(request: DirectModelRequest, background_tasks: BackgroundTasks):
    """
    Gateway proxy for the Direct Optimization Model streaming pipeline.
    Forwards to engine /engine/direct-model/stream and relays SSE events.
    """
    background_tasks.add_task(
        write_system_log, "api_request", request.email,
        "POST /v3/direct-model/stream - Direct model pipeline started",
        {"penalty_choice": request.penalty_choice, "num_reads": request.num_reads}
    )

    async def event_generator():
        async with pipeline_semaphore:
            try:
                async with get_engine_client(timeout=300.0) as client:
                    async with client.stream(
                        "POST",
                        _engine_url("/engine/direct-model/stream"),
                        json=request.model_dump(),
                        headers={"Content-Type": "application/json"},
                    ) as resp:
                        async for line in resp.aiter_lines():
                            if line.startswith("data: "):
                                yield f"{line}\n\n"
            except Exception as e:
                yield f"data: {json.dumps({'step': 'error', 'message': str(e)})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

class GateModelRequest(BaseModel):
    model_text: str = Field(..., min_length=10, max_length=200000)
    shots: Optional[int] = 5000
    email: Optional[str] = None
    session_id: Optional[str] = None
    run_simulator: Optional[bool] = False

@app.post("/v3/gate-model/stream")
async def gate_model_stream(request: GateModelRequest, background_tasks: BackgroundTasks):
    """
    Gateway proxy for the Gate-Based Quantum Compiler streaming pipeline.
    """
    background_tasks.add_task(
        write_system_log, "api_request", request.email,
        "POST /v3/gate-model/stream - Gate-based model pipeline started",
        {"shots": request.shots}
    )

    async def event_generator():
        async with pipeline_semaphore:
            try:
                async with get_engine_client(timeout=300.0) as client:
                    async with client.stream(
                        "POST",
                        _engine_url("/engine/gate-model/stream"),
                        json=request.model_dump(),
                        headers={"Content-Type": "application/json"},
                    ) as resp:
                        async for line in resp.aiter_lines():
                            if line.startswith("data: "):
                                yield f"{line}\n\n"
            except Exception as e:
                yield f"data: {json.dumps({'step': 'error', 'message': str(e)})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )



# =========================================================================
# QUANTUM CHEMISTRY ENGINE ROUTE
# =========================================================================
class ChemistryRequest(BaseModel):
    user_prompt: Optional[str] = ""
    representation: Optional[str] = "explicit"
    smiles_string: Optional[str] = "[H][H]"
    atoms: Optional[list] = []
    basis: Optional[str] = "sto-3g"
    ansatz: Optional[str] = "realamplitudes"
    charge: Optional[int] = 0
    spin: Optional[int] = 0

@app.post("/v3/enterprise/chemistry/solve")
async def solve_chemistry_endpoint(req: ChemistryRequest):
    try:
        sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        from engine.chemistry_engine import solve_quantum_chemistry
        manifest = solve_quantum_chemistry(req.model_dump())
        return {"success": True, "manifest": manifest}
    except Exception as e:
        print(f"[Chemistry Error] {e}")
        raise HTTPException(status_code=500, detail=str(e))

class QMLRequest(BaseModel):
    user_prompt: Optional[str] = "Iris"
    dataset_name: Optional[str] = "Iris"
    task: Optional[str] = "classification"
    max_qubits: Optional[int] = 4

@app.post("/v3/enterprise/qml/solve")
async def solve_qml_endpoint(req: QMLRequest):
    try:
        sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        from engine.qml_engine import solve_qml_experiment
        manifest = solve_qml_experiment(req.model_dump())
        return {"success": True, "manifest": manifest}
    except Exception as e:
        print(f"[QML Error] {e}")
        raise HTTPException(status_code=500, detail=str(e))

class QMLPredictRequest(BaseModel):
    dataset_name: Optional[str] = "Iris"
    user_prompt: Optional[str] = None
    features: Optional[list[float]] = None
    feature_dict: Optional[dict[str, float]] = None
    weights: Optional[list[float]] = None

@app.post("/v3/enterprise/qml/predict")
async def predict_qml_endpoint(req: QMLPredictRequest):
    try:
        sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        from engine.qml_engine import predict_qml_sample
        result = predict_qml_sample(req.model_dump())
        return {"success": True, "prediction": result}
    except Exception as e:
        print(f"[QML Predict Error] {e}")
        raise HTTPException(status_code=500, detail=str(e))


# =========================================================================
# RUN (for local testing)
# =========================================================================
if __name__ == "__main__":
    import argparse
    import uvicorn

    parser = argparse.ArgumentParser(description="OptiOS Backend Gateway")
    parser.add_argument("--workers", type=int, default=1,
                        help="Number of uvicorn worker processes (default: 1 for local dev)")
    args = parser.parse_args()

    port = int(os.environ.get("PORT", 8002))
    workers = int(os.environ.get("UVICORN_WORKERS", args.workers))

    print(f"\nOptiOS API Gateway starting on port {port} ({workers} worker(s))")
    print(f"Proxying Engine: {ENGINE_URL}\n")

    uvicorn.run(
        "main_v3:app",
        host="0.0.0.0",
        port=port,
        workers=workers,
        reload=False,
        log_level="info",
    )


# =====================================================================
# QUANTUM GURU IDE: 33-TOOL AGENT & DIRECT TOOL INVOCATION ENDPOINTS
# (Additive only - Existing 7 studio pipelines remain 100% frozen)
# =====================================================================
import sys
import os
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))
from engine.tools.registry import invoke_quantum_tool, get_all_tool_schemas, TOOL_DISPATCH_TABLE

class IDEToolInvokeRequest(BaseModel):
    tool_name: str
    params: dict[str, Any] = Field(default_factory=dict)

@app.post("/v3/enterprise/ide/tools/invoke")
async def invoke_ide_tool_endpoint(req: IDEToolInvokeRequest):
    """
    Direct execution gateway for any of the 33 Quantum AI Tools.
    """
    try:
        result = invoke_quantum_tool(req.tool_name, req.params)
        return {
            "success": True,
            "tool_name": req.tool_name,
            "result": result
        }
    except Exception as e:
        logger.error(f"Tool execution failed for {req.tool_name}: {e}")
        raise HTTPException(status_code=400, detail=str(e))

@app.get("/v3/enterprise/ide/tools/schemas")
async def get_ide_tool_schemas_endpoint():
    """
    Returns OpenAI/Groq/RunPod function calling schemas for all 33 tools.
    """
    return {
        "total_tools": len(TOOL_DISPATCH_TABLE),
        "tools": get_all_tool_schemas()
    }

# =====================================================================
# QUANTUM GURU IDE: PROJECT MEMORY & AUDIT TRAIL ENDPOINTS
# =====================================================================
from engine.memory.project_memory import memory_manager, MemoryTurn, ProjectMemoryLedger

class RecordMemoryTurnRequest(BaseModel):
    project_id: str
    turn: MemoryTurn

@app.get("/v3/enterprise/ide/memory/{project_id}")
async def get_project_memory_endpoint(project_id: str):
    """
    Returns full chronological audit ledger for a quantum project.
    """
    try:
        ledger = memory_manager.get_memory(project_id)
        return {"success": True, "ledger": ledger.model_dump()}
    except Exception as e:
        logger.error(f"Error fetching memory for {project_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/v3/enterprise/ide/memory/turn")
async def record_memory_turn_endpoint(req: RecordMemoryTurnRequest):
    """
    Appends a new turn (user prompt, agent called, tools invoked, code changes) to project memory.
    """
    try:
        updated_ledger = memory_manager.record_turn(req.project_id, req.turn)
        return {"success": True, "total_turns": updated_ledger.total_turns}
    except Exception as e:
        logger.error(f"Error recording memory turn: {e}")
        raise HTTPException(status_code=400, detail=str(e))

@app.delete("/v3/enterprise/ide/memory/{project_id}")
async def clear_project_memory_endpoint(project_id: str):
    """
    Clears project memory history for a fresh slate.
    """
    try:
        memory_manager.clear_memory(project_id)
        return {"success": True, "message": f"Memory cleared for project {project_id}"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# =====================================================================
# QUANTUM GURU IDE: CONTEXT-AWARE AGENTIC COPILOT CHAT ENDPOINT
# =====================================================================
class IDEAgentChatRequest(BaseModel):
    project_id: str = "my-quantum-project"
    user_message: str
    active_file: str = "main.py"
    file_content: str = ""
    target_backend: str = "aer_simulator"
    optimization_level: int = 2
    model_engine: str = "groq"
    conversation_id: Optional[str] = None
    history: list[dict[str, str]] = Field(default_factory=list)  # Deprecated & ignored server-side; history is loaded from ConversationStore.
    terminal_output: str = ""
    execution_context: Dict[str, Any] = Field(default_factory=dict)

from engine.agent import global_quantum_agent
from engine.conversation_store import ConversationStore, normalize_conversation_id
from engine.guardrails import detect_jailbreak
from fastapi.responses import StreamingResponse
import json

conversation_store = ConversationStore(db=db)


def _resolve_authenticated_user(request: Request) -> str:
    """Return the HMAC-verified user identity (sub/email) from gateway auth middleware."""
    identity = getattr(request.state, "identity", None)
    if identity is not None:
        sub = getattr(identity, "sub", None) or (identity.get("sub") if isinstance(identity, dict) else None)
        if isinstance(sub, str) and sub.strip():
            return sub.strip().lower()
    return "local_dev_user"


def _should_persist_exchange(user_message: str, assistant_text: str) -> bool:
    """Never persist jailbreak-blocked turns, empty responses, or error fallbacks."""
    if not user_message or not assistant_text:
        return False
    if detect_jailbreak(user_message) is not None:
        return False
    if "AI is under maintenance" in assistant_text or "Input Length Exceeded" in assistant_text:
        return False
    return True


@app.post("/v3/enterprise/ide/agent/chat")
async def ide_agent_chat_endpoint(req: IDEAgentChatRequest, request: Request):
    """
    Quantum Guru V4 Agent Endpoint with Server-Side Conversation Store:
    Ignores client-supplied `history` to prevent forged assistant-turn priming, loads the
    last 6 verified turns from MongoDB (or LRU fallback) keyed by (user_id, project_id, conversation_id),
    and persists verified exchanges after completion.
    """
    try:
        user_id = _resolve_authenticated_user(request)
        conv_id = normalize_conversation_id(req.conversation_id)
        server_history = await conversation_store.load_recent_turns(
            user_id=user_id,
            project_id=req.project_id,
            conversation_id=conv_id,
        )

        res = await global_quantum_agent.run_turn(
            project_id=req.project_id,
            user_message=req.user_message,
            active_file=req.active_file,
            file_content=req.file_content,
            target_backend=req.target_backend,
            optimization_level=req.optimization_level,
            model_engine=req.model_engine,
            terminal_output=req.terminal_output,
            execution_context=req.execution_context,
            history=server_history,
        )

        reply_text = res.get("response_text", "") if isinstance(res, dict) else ""
        if _should_persist_exchange(req.user_message, reply_text):
            ws_mode = str((req.execution_context or {}).get("workspace_mode") or "ide_qiskit")
            await conversation_store.append_exchange(
                user_id=user_id,
                project_id=req.project_id,
                conversation_id=conv_id,
                user_text=req.user_message,
                assistant_text=reply_text,
                workspace_mode=ws_mode,
            )

        if isinstance(res, dict):
            res["conversation_id"] = conv_id
        return res
    except Exception as e:
        print(f"Error in QuantumAgent: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/v3/enterprise/ide/agent/stream")
async def ide_agent_stream_endpoint(req: IDEAgentChatRequest, request: Request):
    """
    Real-Time SSE EventStream for Quantum Guru IDE:
    Streams Actions, Tool Observations, AST Mutations, and Quantum Telemetry live over SSE,
    using server-verified conversation history from ConversationStore.
    """
    user_id = _resolve_authenticated_user(request)
    conv_id = normalize_conversation_id(req.conversation_id)
    server_history = await conversation_store.load_recent_turns(
        user_id=user_id,
        project_id=req.project_id,
        conversation_id=conv_id,
    )

    async def event_generator():
        final_reply = ""
        try:
            async for event in global_quantum_agent.run_stream(
                project_id=req.project_id,
                user_message=req.user_message,
                active_file=req.active_file,
                file_content=req.file_content,
                target_backend=req.target_backend,
                optimization_level=req.optimization_level,
                model_engine=req.model_engine,
                terminal_output=req.terminal_output,
                execution_context=req.execution_context,
                history=server_history,
            ):
                if hasattr(event, "response_text") and event.response_text:
                    final_reply = event.response_text
                data = json.dumps(event.model_dump())
                yield f"data: {data}\n\n"
            if _should_persist_exchange(req.user_message, final_reply):
                ws_mode = str((req.execution_context or {}).get("workspace_mode") or "ide_qiskit")
                await conversation_store.append_exchange(
                    user_id=user_id,
                    project_id=req.project_id,
                    conversation_id=conv_id,
                    user_text=req.user_message,
                    assistant_text=final_reply,
                    workspace_mode=ws_mode,
                )
        except Exception as e:
            err_data = json.dumps({"event_type": "error", "error": str(e)})
            yield f"data: {err_data}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


# =========================================================================
# PHASE 1: DIRECT SANDBOX SIMULATOR EXECUTOR (QISKIT AER & D-WAVE ANNEALER)
# =========================================================================
try:
    from engine.runtime.execution_runner import run_code_sandbox, CodeExecutionRequest, CodeExecutionResponse
except ImportError:
    from v3.engine.runtime.execution_runner import run_code_sandbox, CodeExecutionRequest, CodeExecutionResponse

from starlette.concurrency import run_in_threadpool
import asyncio
import uuid

# Concurrency Controller: Up to 4 simultaneous CPU-intensive quantum simulations (queued in memory for 20+ users)
SIMULATION_SEMAPHORE = asyncio.Semaphore(8)
_worker_slot_counter = 0

@app.post("/v3/enterprise/ide/execute", response_model=CodeExecutionResponse)
async def ide_code_execute_endpoint(req: CodeExecutionRequest):
    """
    High-performance non-blocking execution of Qiskit circuits and D-Wave models.
    Uses an async Semaphore(8) queue and worker threadpool to handle concurrent users smoothly.
    Assigns a unique Simulator Run ID (SIM-AER-XXXX / SIM-DWAVE-XXXX) to every execution.
    """
    global _worker_slot_counter
    _worker_slot_counter = (_worker_slot_counter % 8) + 1
    slot = _worker_slot_counter

    backend_prefix = "AER" if (req.target_backend == "aer_simulator" or "qiskit" in (req.code or "")) else "DWAVE"
    sim_id = f"SIM-{backend_prefix}-{uuid.uuid4().hex[:8].upper()}"

    t_queue_0 = time.time()
    try:
        async with SIMULATION_SEMAPHORE:
            queue_wait_ms = round((time.time() - t_queue_0) * 1000, 2)
            res = await run_in_threadpool(
                run_code_sandbox, 
                req=req, 
                simulator_id=sim_id, 
                worker_slot=slot, 
                queue_wait_ms=queue_wait_ms
            )
            return res
    except Exception as e:
        print(f"Error executing code in sandbox: {e}")
        return CodeExecutionResponse(
            success=False,
            simulator_id=sim_id,
            worker_slot=slot,
            error=str(e),
            stderr=str(e)
        )


# =========================================================================
# PHASE 2: DIRECT FAST D-WAVE SIMULATED ANNEALING ENDPOINT (N <= 200)
# =========================================================================
class QuboSimulateRequest(BaseModel):
    qubo: Optional[Dict[str, float]] = None
    matrix: Optional[List[List[float]]] = None
    variables: Optional[List[str]] = None
    offset: Optional[float] = 0.0
    num_reads: Optional[int] = 1000
    seed: Optional[int] = None


class QuboSimulateResponse(BaseModel):
    success: bool
    energy: float = 0.0
    sample: Dict[str, int] = {}
    num_variables: int = 0
    variables: List[str] = []
    qubo_matrix: List[List[float]] = []
    energy_distribution: List[Dict[str, Any]] = []
    num_reads: int = 1000
    execution_time_ms: float = 0.0
    error: Optional[str] = None


@app.post("/v3/enterprise/dwave/simulate-qubo", response_model=QuboSimulateResponse)
async def simulate_qubo_endpoint(req: QuboSimulateRequest):
    """
    Ultra-fast local simulated annealing solver for QUBO matrices up to N=200 variables.
    Bypasses Leap cloud queues and minor embedding overhead for real-time UI interactivity.
    """
    t0 = time.time()
    try:
        import dimod
        import neal

        sparse_q = {}
        var_names = req.variables or []

        # Case 1: Dense 2D matrix provided
        if req.matrix and len(req.matrix) > 0:
            n = len(req.matrix)
            if not var_names or len(var_names) != n:
                var_names = [f"x{i}" for i in range(n)]

            for r in range(n):
                for c in range(r, n):
                    if r == c:
                        val = float(req.matrix[r][c])
                    else:
                        # If symmetric, coupler is matrix[r][c]; if upper-triangular, sum both
                        val_rc = float(req.matrix[r][c])
                        val_cr = float(req.matrix[c][r])
                        if abs(val_rc - val_cr) < 1e-5:
                            val = val_rc
                        else:
                            val = val_rc + val_cr
                    if abs(val) > 1e-6:
                        sparse_q[(var_names[r], var_names[c])] = val

        # Case 2: Sparse dict provided
        elif req.qubo:
            extracted_vars = set()
            for k, val in req.qubo.items():
                if abs(float(val)) < 1e-6:
                    continue
                cleaned = str(k).strip("()[]{} ")
                parts = [p.strip().strip("'\"") for p in cleaned.split(",")]
                if len(parts) == 2:
                    u, v = parts[0], parts[1]
                else:
                    u, v = str(k), str(k)
                sparse_q[(u, v)] = float(val)
                extracted_vars.add(u)
                extracted_vars.add(v)

            if not var_names:
                var_names = sorted(list(extracted_vars))

        else:
            raise ValueError("Either 'matrix' or 'qubo' dictionary must be provided.")

        if not var_names:
            var_names = ["x0"]
            sparse_q[("x0", "x0")] = 0.0

        num_vars = len(var_names)
        num_reads = min(max(10, req.num_reads or 1000), 10000)

        # Build BQM and solve using neal
        bqm = dimod.BinaryQuadraticModel.from_qubo(sparse_q, offset=float(req.offset or 0.0))
        sampler = neal.SimulatedAnnealingSampler()
        kwargs = {}
        if req.seed is not None:
            kwargs["seed"] = req.seed

        sampleset = sampler.sample(bqm, num_reads=num_reads, **kwargs).aggregate()
        best = sampleset.first

        # Extract energy distribution (top 15 states)
        energy_dist = []
        for s in sampleset.data(fields=['sample', 'energy', 'num_occurrences'], sorted_by='energy'):
            clean_sample = {str(k): int(v) for k, v in s.sample.items()}
            bitstring = "".join(str(clean_sample.get(v, 0)) for v in var_names)
            energy_dist.append({
                "energy": round(float(s.energy), 4),
                "sample": clean_sample,
                "num_occurrences": int(s.num_occurrences),
                "bitstring": bitstring
            })
            if len(energy_dist) >= 15:
                break

        # Reconstruct dense N x N matrix for the frontend
        var_to_idx = {v: i for i, v in enumerate(var_names)}
        dense_matrix = [[0.0] * num_vars for _ in range(num_vars)]
        for (u, v), w in sparse_q.items():
            if u in var_to_idx and v in var_to_idx:
                i, j = var_to_idx[u], var_to_idx[v]
                dense_matrix[i][j] = round(float(w), 4)
                if i != j:
                    dense_matrix[j][i] = round(float(w), 4)

        exec_ms = round((time.time() - t0) * 1000, 2)

        return QuboSimulateResponse(
            success=True,
            energy=round(float(best.energy), 4),
            sample={str(k): int(v) for k, v in best.sample.items()},
            num_variables=num_vars,
            variables=var_names,
            qubo_matrix=dense_matrix,
            energy_distribution=energy_dist,
            num_reads=num_reads,
            execution_time_ms=exec_ms
        )

    except Exception as e:
        exec_ms = round((time.time() - t0) * 1000, 2)
        return QuboSimulateResponse(
            success=False,
            error=str(e),
            execution_time_ms=exec_ms
        )


# =========================================================================
# DATA INGRESS & EGRESS CONNECTORS PROXIES (Pillar 2)
# =========================================================================
@app.post("/v3/enterprise/connectors/ingress/csv")
async def proxy_connectors_csv_ingress(req: dict):
    """
    Proxies CSV ingress requests to the Quantum AI Engine.
    """
    try:
        async with get_engine_client(timeout=30.0) as client:
            resp = await client.post(_engine_url("/engine/connectors/ingress/csv"), json=req)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Ingress proxy failure: {str(e)}")

@app.post("/v3/enterprise/connectors/egress")
async def proxy_connectors_egress(req: dict):
    """
    Proxies solution and Q-matrix egress export requests to the Quantum AI Engine.
    """
    try:
        async with get_engine_client(timeout=30.0) as client:
            resp = await client.post(_engine_url("/engine/connectors/egress"), json=req)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Egress proxy failure: {str(e)}")


# =========================================================================
# RESTAURANT & WORKFORCE ROSTERING PROXIES (P0 Native CP-SAT)
# =========================================================================
@app.post("/v3/enterprise/roster/validate")
async def proxy_roster_validate(req: dict):
    try:
        async with get_engine_client(timeout=30.0) as client:
            resp = await client.post(_engine_url("/engine/roster/validate"), json=req)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Roster validate proxy failure: {str(e)}")


@app.post("/v3/enterprise/roster/import")
async def proxy_roster_import(req: dict):
    try:
        async with get_engine_client(timeout=30.0) as client:
            resp = await client.post(_engine_url("/engine/roster/import"), json=req)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Roster import proxy failure: {str(e)}")


@app.post("/v3/enterprise/roster/solve")
async def proxy_roster_solve(req: dict):
    try:
        # Allow generous timeout for configurable CP-SAT budgets up to 120s+
        async with get_engine_client(timeout=180.0) as client:
            resp = await client.post(_engine_url("/engine/roster/solve"), json=req)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Roster solve proxy failure: {str(e)}")


@app.post("/v3/enterprise/roster/export")
async def proxy_roster_export(req: dict):
    try:
        async with get_engine_client(timeout=30.0) as client:
            resp = await client.post(_engine_url("/engine/roster/export"), json=req)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Roster export proxy failure: {str(e)}")


@app.get("/v3/enterprise/roster/template")
async def proxy_roster_template(num_employees: int = 30):
    try:
        async with get_engine_client(timeout=30.0) as client:
            resp = await client.get(_engine_url(f"/engine/roster/template?num_employees={num_employees}"))
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail=resp.text)
            return resp.json()
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Roster template proxy failure: {str(e)}")
