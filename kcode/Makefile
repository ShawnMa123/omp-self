VERSION ?= 0.1.0
LDFLAGS := -s -w -X main.version=$(VERSION)

.PHONY: build build-win test clean

build:
	GOPROXY=off CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o kcode ./cmd/kcode

build-win:
	GOPROXY=off CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o kcode.exe ./cmd/kcode

test:
	GOPROXY=off go test -race -v ./...

clean:
	rm -f kcode kcode.exe
