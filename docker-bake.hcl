group "default" {
  targets = ["backend", "frontend"]
}

target "backend" {
  context = "./backend"
  platforms = ["linux/amd64"]
  tags = ["ghcr.io/x-rays5/hng-stats-backend:latest"]
  cache-from = ["type=gha,scope=backend-amd64"]
  cache-to = ["type=gha,scope=backend-amd64,mode=max"]
}

target "frontend" {
  context = "./frontend"
  platforms = ["linux/amd64"]
  tags = ["ghcr.io/x-rays5/hng-stats-frontend:latest"]
  cache-from = ["type=gha,scope=frontend-amd64"]
  cache-to = ["type=gha,scope=frontend-amd64,mode=max"]
}
