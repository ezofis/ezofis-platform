# Common tasks. Run `make help`. Each target runs in the area it names.
.DEFAULT_GOAL := help
.PHONY: help web-install web-dev web-check api-build api-test agents-test ocr-check viewer-check check scan

help: ## Show this list
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

web-install: ## Install web app packages
	cd apps/web && npm ci
web-dev: ## Run the web app on http://localhost:3000
	cd apps/web && npm run dev
web-check: ## Type-check, test and build the web app
	cd apps/web && npx tsc -b && npx vitest run && npm run build
api-build: ## Build the API
	dotnet build services/api/SaaSApp.sln
api-test: ## Test the API
	dotnet test services/api/SaaSApp.sln
agents-test: ## Test the agents
	cd services/agents && pytest -q
ocr-check: ## Syntax-check the OCR service
	python3 -m compileall -q services/ocr/function_app.py services/ocr/ocr.py
viewer-check: ## Syntax-check the office viewer
	cd services/office-viewer && node --check server.js
check: web-check api-test agents-test ocr-check viewer-check ## Everything CI runs
scan: ## Scan the tree for secrets (needs Docker)
	docker run --rm -v "$(PWD):/repo" ghcr.io/gitleaks/gitleaks:v8.21.2 detect --source /repo --no-git --redact --config /repo/.gitleaks.toml
