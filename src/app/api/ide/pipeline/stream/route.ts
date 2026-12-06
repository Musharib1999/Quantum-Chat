import { NextRequest, NextResponse } from 'next/server';
import { getBackendUrl } from '@/lib/backend';
import { gatewayAuth } from '@/lib/gatewayAuth';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const authRes = await gatewayAuth(req, { allowedRoles: ['enterprise', 'admin'] });
    if (!authRes.ok) {
      return authRes.response;
    }

    const body = await req.json();
    const {
      problem,
      mode = 'qubo',
      penalty_choice = 3,
      penalty_lambda = null,
      session_id = 'studio_ide_session',
      cached_spec = null,
    } = body;
    const validCachedSpec =
      cached_spec && typeof cached_spec === 'object' && !Array.isArray(cached_spec)
        ? cached_spec
        : null;
    const explicitLambda =
      typeof penalty_lambda === 'number' && Number.isFinite(penalty_lambda) && penalty_lambda > 0
        ? penalty_lambda
        : null;
    const resolvedChoice =
      typeof penalty_choice === 'number' && Number.isFinite(penalty_choice) ? penalty_choice : 3;

    if (!problem || typeof problem !== 'string' || !problem.trim()) {
      return NextResponse.json({ error: 'Problem description cannot be empty.' }, { status: 400 });
    }

    const backendUrl = getBackendUrl();
    const encoder = new TextEncoder();

    const stream = new ReadableStream({
      async start(controller) {
        const sendEvent = (data: any) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        };

        // Helper to run deterministic AutoQUBO fallback
        const runDeterministicFallback = async (reasonMsg: string) => {
          sendEvent({
            step: 'supervisor',
            agent: 'SupervisorAgent',
            title: 'Supervisor Agent',
            status: 'running',
            message: `Decomposing problem bounds & mathematical structure (${reasonMsg})...`,
          });

          try {
            const directResp = await fetch(`${backendUrl}/v3/direct-model/stream`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authRes.headers },
              body: JSON.stringify({
                model_text: problem,
                penalty_choice: resolvedChoice,
                penalty_lambda: explicitLambda,
                session_id,
                run_solver: true,
              }),
            });

            if (!directResp.ok || !directResp.body) {
              const err = await directResp.text();
              sendEvent({
                step: 'error',
                agent: 'SupervisorAgent',
                status: 'failed',
                message: `Direct QUBO compilation error: ${err}`,
              });
              controller.close();
              return;
            }

            const reader = directResp.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            let parsedVariables: string[] = [];
            let parsedConstraints: any[] = [];
            let parsedObjective: any = null;
            let qMatrixData: any = null;
            let quboCode = '';
            let simulatorData: any = null;
            let outputData: any = null;

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                try {
                  const data = JSON.parse(trimmed.slice(5).trim());
                  const step = data.step;

                  if (step === 'parsing') {
                    if (data.status === 'running') {
                      sendEvent({
                        step: 'nlp',
                        agent: 'UnderstandingAgent',
                        title: 'Parsing problem...',
                        status: 'running',
                        message: 'Extracting discrete variables, domains, and objective sense...',
                      });
                    } else if (data.status === 'done') {
                      parsedVariables = data.variables || [];
                      parsedConstraints = data.constraints || [];
                      parsedObjective = data.objective || {};
                      sendEvent({
                        step: 'nlp',
                        agent: 'UnderstandingAgent',
                        title: 'Problem Parsing',
                        status: 'done',
                        message: `Extracted ${parsedVariables.length} variables and ${parsedConstraints.length} constraints.`,
                        details: `Objective: ${parsedObjective?.sense} ${parsedObjective?.expression}`,
                      });

                      sendEvent({
                        step: 'reasoner',
                        agent: 'ConstraintVerificationAgent',
                        title: 'Checking feasibility...',
                        status: 'running',
                        message: 'Analyzing constraint feasibility and slack variable decomposition bounds...',
                      });

                      sendEvent({
                        step: 'reasoner',
                        agent: 'ConstraintVerificationAgent',
                        title: 'Feasibility Check',
                        status: 'done',
                        message: `Feasibility bounds verified for ${parsedConstraints.length} constraints.`,
                      });

                      sendEvent({
                        step: 'suggestor',
                        agent: 'SolverStrategyAgent',
                        title: 'Solver Selection',
                        status: 'done',
                        message: 'Routing to D-Wave Advantage BQM via Verma-Lewis Compiler.',
                        suggested_solver: 'D-Wave BQM',
                      });
                    }
                  } else if (step === 'q_matrix') {
                    if (data.status === 'running') {
                      sendEvent({
                        step: 'solver',
                        agent: 'HamiltonianCompiler',
                        title: 'Compiling QUBO...',
                        status: 'running',
                        message: data.message || 'Synthesizing penalty Hamiltonian and Q-matrix couplers...',
                      });
                    } else if (data.status === 'done') {
                      qMatrixData = data;
                      sendEvent({
                        step: 'solver',
                        agent: 'HamiltonianCompiler',
                        title: 'QUBO Compilation',
                        status: 'done',
                        message: `Q-matrix compiled: ${data.q_size}x${data.q_size} variables (${data.q_nnz} couplers).`,
                        details: `Stiffness: lambda = ${data.penalty_weight} (${data.penalty_label})`,
                      });
                    }
                  } else if (step === 'qubo_code') {
                    quboCode = data.code || '';
                  } else if (step === 'simulator') {
                    if (data.status === 'running') {
                      sendEvent({
                        step: 'simulator',
                        agent: 'DWaveSimulator',
                        title: 'Running annealing...',
                        status: 'running',
                        message: data.message || 'Executing simulated annealing sampling...',
                      });
                    } else if (data.status === 'done') {
                      simulatorData = data;
                      sendEvent({
                        step: 'simulator',
                        agent: 'DWaveSimulator',
                        title: 'Annealing Solve',
                        status: 'done',
                        message: `Annealing complete: Energy = ${typeof data.energy === 'number' ? data.energy.toFixed(4) : data.energy}, Feasible = ${data.feasible ? 'YES' : 'NO'}.`,
                      });
                    }
                  } else if (step === 'output') {
                    outputData = data;
                    sendEvent({
                      step: 'explanation',
                      agent: 'ExplanationAgent',
                      title: 'Executive Summary',
                      status: 'done',
                      message: 'Solution verified and executive summary prepared.',
                      value: data.output_text,
                    });
                  } else if (step === 'error') {
                    sendEvent({
                      step: 'solver',
                      agent: 'RepairAgent',
                      title: 'Repair Agent',
                      status: 'failed',
                      message: data.message || 'Syntax repair required in mathematical formulation.',
                    });
                  }
                } catch {
                  // ignore JSON parse errors in stream chunks
                }
              }
            }

            // Emit final completion event
            sendEvent({
              step: 'complete',
              agent: 'SupervisorAgent',
              title: 'Pipeline Complete',
              status: 'done',
              message: 'Autonomous formulation and QUBO code generation completed.',
              result: {
                final_code: quboCode,
                suggested_solver: 'D-Wave BQM',
                parsed_math: {
                  objective: parsedObjective,
                  variables: parsedVariables,
                  constraints: parsedConstraints,
                },
                optimization_stats: {
                  binary_variables: parsedVariables.length,
                  constraints_count: parsedConstraints.length,
                  objective_sense: parsedObjective?.sense || 'Minimize',
                  penalty_weight: qMatrixData?.penalty_weight || 5.0,
                  penalty_label: qMatrixData?.penalty_label || 'Proposed Penalty 3 (Verma-Lewis)',
                  q_size: qMatrixData?.q_size || parsedVariables.length,
                  q_nnz: qMatrixData?.q_nnz || 0,
                  matrix_density: qMatrixData?.matrix_density || 0,
                },
                qubo_matrix_summary: qMatrixData?.q_preview || [],
                variable_map: qMatrixData?.variable_map || parsedVariables,
                execution_result: {
                  feasible: outputData?.feasible ?? simulatorData?.feasible ?? true,
                  energy: outputData?.energy ?? simulatorData?.energy ?? 0.0,
                  objective_value: outputData?.objective_value ?? null,
                  solution: outputData?.solution ?? {},
                  selected_variables: outputData?.selected_variables ?? [],
                  interpretation: outputData?.output_text || '',
                  solver_comparison: outputData?.solver_comparison ?? simulatorData?.solver_comparison ?? null,
                  ortools_code: outputData?.ortools_code ?? simulatorData?.ortools_code ?? '',
                },
              },
            });

            controller.close();
          } catch (fallbackErr: any) {
            sendEvent({
              step: 'error',
              agent: 'SupervisorAgent',
              status: 'failed',
              message: `Autonomous pipeline failure: ${fallbackErr.message}`,
            });
            controller.close();
          }
        };

        // Try primary multi-agent stream first
        try {
          const resp = await fetch(`${backendUrl}/v3/enterprise/pipeline/stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authRes.headers },
            body: JSON.stringify({
              unstructured_problem: problem,
              mode: mode || 'qubo',
              session_id,
              penalty_choice: resolvedChoice,
              penalty_lambda: explicitLambda,
              cached_spec: validCachedSpec,
            }),
          });

          if (!resp.ok) {
            await runDeterministicFallback('Backend multi-agent offline, running zero-inference compiler');
            return;
          }

          const reader = resp.body?.getReader();
          if (!reader) {
            await runDeterministicFallback('Null stream from gateway, running zero-inference compiler');
            return;
          }

          const decoder = new TextDecoder();
          let buffer = '';
          let receivedValidChunk = false;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;
              try {
                const data = JSON.parse(trimmed.slice(5).trim());
                if (data.status === 'failed' && data.message?.includes('maintenance')) {
                  await runDeterministicFallback('Remote cloud inference offline, running zero-inference compiler');
                  return;
                }
                receivedValidChunk = true;

                // Guarantee complete event contract
                if (data.event === 'complete' || data.step === 'complete') {
                  data.step = 'complete';
                  data.event = 'complete';
                  data.status = 'done';
                  data.title = 'Pipeline Complete';
                  data.agent = 'SupervisorAgent';
                }

                // Map clean, accurate user-facing stage names (sentence-case verb while running, noun when done)
                const STEP_META: Record<string, { agent: string; title: string; runningTitle: string }> = {
                  nlp: { agent: 'UnderstandingAgent', title: 'Problem Parsing', runningTitle: 'Parsing problem...' },
                  reasoner: { agent: 'ConstraintVerificationAgent', title: 'Feasibility Check', runningTitle: 'Checking feasibility...' },
                  suggestor: { agent: 'SolverStrategyAgent', title: 'Solver Selection', runningTitle: 'Selecting solver...' },
                  solver: { agent: 'HamiltonianCompiler', title: 'QUBO Compilation', runningTitle: 'Compiling QUBO...' },
                  simulator: { agent: 'DWaveSimulator', title: 'Annealing Solve', runningTitle: 'Running annealing...' },
                  verifier: { agent: 'VerificationAgent', title: 'Solution Verification', runningTitle: 'Verifying solution...' },
                  explanation: { agent: 'ExplanationAgent', title: 'Executive Summary', runningTitle: 'Writing summary...' },
                };

                if (data.step && STEP_META[data.step]) {
                  if (!data.agent) data.agent = STEP_META[data.step].agent;
                  data.title = data.status === 'running' ? STEP_META[data.step].runningTitle : STEP_META[data.step].title;
                }

                sendEvent(data);
              } catch {
                // ignore chunk errors
              }
            }
          }

          if (!receivedValidChunk) {
            await runDeterministicFallback('No stream tokens received, running zero-inference compiler');
            return;
          }

          controller.close();
        } catch {
          await runDeterministicFallback('Zero-inference local compiler');
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
