package android

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"Hadice/backend/adb"
)

const (
	dartProfileMethod = "ext.dart.io.getHttpProfile"
	dartLoggingMethod = "ext.dart.io.httpEnableTimelineLogging"
	dartPollInterval  = time.Second
	dartRPCTimeout    = 3 * time.Second
	dartEpochMicros   = 100_000_000_000_000
)

var dartServiceLine = regexp.MustCompile(`(?:The Dart VM service is listening on|Observatory listening on) (http://(?:127\.0\.0\.1|\[::1\]):[0-9]+/[A-Za-z0-9_=/+-]*)`)

type dartCaptureSession struct {
	pid    int
	cancel context.CancelFunc
	ready  chan struct{}
	done   chan struct{}
	active bool // Read after ready is closed.
}

type dartVMService struct {
	client *http.Client
	url    url.URL
}

type dartIsolate struct {
	since      int64
	firstStart int64
	restore    bool
	seen       map[string]bool // true for completed requests
}

type dartHTTPProfile struct {
	Timestamp int64             `json:"timestamp"`
	Requests  []dartHTTPRequest `json:"requests"`
}

type dartHTTPMessage struct {
	Headers    map[string][]string `json:"headers"`
	EndTime    int64               `json:"endTime"`
	StatusCode int                 `json:"statusCode"`
	Error      string              `json:"error"`
}

type dartHTTPRequest struct {
	ID           string          `json:"id"`
	Method       string          `json:"method"`
	URI          string          `json:"uri"`
	StartTime    int64           `json:"startTime"`
	EndTime      int64           `json:"endTime"`
	Request      dartHTTPMessage `json:"request"`
	Response     dartHTTPMessage `json:"response"`
	RequestBody  []byte          `json:"requestBody"`
	ResponseBody []byte          `json:"responseBody"`
}

func startDartCapture(config CaptureConfig, runID string) *dartCaptureSession {
	ctx, cancel := context.WithCancel(context.Background())
	session := &dartCaptureSession{pid: config.PID, cancel: cancel, ready: make(chan struct{}), done: make(chan struct{})}
	go session.run(ctx, config, runID)
	return session
}

func (s *dartCaptureSession) stop() {
	s.cancel()
	<-s.done
}

func (s *dartCaptureSession) run(ctx context.Context, config CaptureConfig, runID string) {
	defer close(s.done)
	serviceURL := findDartVMService(ctx, config.DeviceID, config.PID)
	if serviceURL == nil || ctx.Err() != nil {
		close(s.ready)
		return
	}

	err := s.capture(ctx, config, runID, serviceURL)
	if s.active {
		if err != nil && ctx.Err() == nil {
			log.Printf("[DartCapture] Polling stopped for PID %d: %v", config.PID, err)
		}
		return
	}
	if err != nil && ctx.Err() == nil {
		log.Printf("[DartCapture] Unable to connect to PID %d: %v", config.PID, err)
		if config.EmitEvent != nil {
			config.EmitEvent("androidCapture:dartConnectionFailed", map[string]interface{}{
				"deviceId": config.DeviceID, "packageName": config.PackageName, "pid": config.PID,
			})
		}
	}
	close(s.ready)
}

func (s *dartCaptureSession) waitActive(stopped <-chan struct{}) bool {
	timer := time.NewTimer(6 * time.Second)
	defer timer.Stop()
	select {
	case <-stopped:
		return false
	case <-timer.C:
		return false
	case <-s.ready:
		return s.active
	}
}

func findDartVMService(ctx context.Context, deviceID string, pid int) *url.URL {
	args := []string{"-s", deviceID, "logcat", "--pid=" + strconv.Itoa(pid), "-s", "flutter:I"}
	logcat := func(ctx context.Context, flags ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, adb.GetAdbPath(), append(append([]string{}, args...), flags...)...)
		adb.HideWindowsConsoleWindow(cmd)
		return cmd
	}

	// Prefer the most recent announcement already in the PID's logs.
	history, cancelHistory := context.WithTimeout(ctx, 2*time.Second)
	output, err := logcat(history, "-d").Output()
	cancelHistory()
	if err == nil {
		if service := parseDartVMService(string(output)); service != nil {
			return service
		}
	}

	// Start with buffered entries to cover the gap between the two logcat calls.
	// Keep following live entries while the capture session is active.
	stream, cancelStream := context.WithCancel(ctx)
	defer cancelStream()
	cmd := logcat(stream)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil
	}
	if err := cmd.Start(); err != nil {
		return nil
	}
	defer func() {
		cancelStream()
		_ = cmd.Wait()
	}()
	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		if service := parseDartVMService(scanner.Text()); service != nil {
			return service
		}
	}
	return nil
}

func parseDartVMService(output string) *url.URL {
	matches := dartServiceLine.FindAllStringSubmatch(output, -1)
	for i := len(matches) - 1; i >= 0; i-- {
		service, err := url.Parse(matches[i][1])
		if err != nil {
			continue
		}
		port, _ := strconv.Atoi(service.Port())
		if port > 0 && port <= 65535 && strings.HasSuffix(service.Path, "/") {
			return service
		}
	}
	return nil
}

func (s *dartCaptureSession) capture(ctx context.Context, config CaptureConfig, runID string, serviceURL *url.URL) error {
	result, err := adb.ExecuteAdbWithTimeout([]string{"-s", config.DeviceID, "forward", "tcp:0", "tcp:" + serviceURL.Port()}, dartRPCTimeout)
	if err != nil || result == nil || !result.Success {
		return errors.New("adb forward failed")
	}
	port, err := strconv.Atoi(strings.TrimSpace(result.Output))
	if err != nil || port < 1 || port > 65535 {
		return errors.New("adb returned an invalid local port")
	}
	defer func() {
		result, err := adb.ExecuteAdbWithTimeout([]string{"-s", config.DeviceID, "forward", "--remove", "tcp:" + strconv.Itoa(port)}, 2*time.Second)
		if err != nil || result == nil || !result.Success {
			log.Printf("[DartCapture] Could not remove forward tcp:%d", port)
		}
	}()
	serviceURL.Host = net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	transport := &http.Transport{}
	defer transport.CloseIdleConnections()
	vm := dartVMService{
		client: &http.Client{
			Transport:     transport,
			Timeout:       dartRPCTimeout,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
		},
		url: *serviceURL,
	}

	isolates := make(map[string]*dartIsolate)
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), dartRPCTimeout)
		defer cancel()
		for id, isolate := range isolates {
			if isolate.restore {
				_ = vm.call(cleanup, dartLoggingMethod, url.Values{"isolateId": {id}, "enabled": {"false"}}, nil)
			}
		}
	}()

	startup, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	for {
		err := vm.refreshIsolates(startup, isolates)
		if err == nil {
			break
		}
		select {
		case <-startup.Done():
			return err
		case <-time.After(500 * time.Millisecond):
		}
	}
	s.active = true
	close(s.ready)

	ticker := time.NewTicker(dartPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
		// Reconcile isolates because Flutter can spawn workers or hot restart.
		if err := vm.refreshIsolates(ctx, isolates); err != nil {
			continue
		}
		for id, isolate := range isolates {
			vm.poll(ctx, config, runID, id, isolate)
		}
	}
}

func (vm dartVMService) refreshIsolates(ctx context.Context, isolates map[string]*dartIsolate) error {
	var info struct {
		Isolates []struct {
			ID string `json:"id"`
		} `json:"isolates"`
	}
	if err := vm.call(ctx, "getVM", nil, &info); err != nil {
		return err
	}
	live := make(map[string]bool, len(info.Isolates))
	for _, isolate := range info.Isolates {
		id := isolate.ID
		live[id] = true
		if isolates[id] != nil {
			continue
		}
		params := url.Values{"isolateId": {id}}
		var logging struct {
			Enabled bool `json:"enabled"`
		}
		var profile dartHTTPProfile
		if vm.call(ctx, dartLoggingMethod, params, &logging) != nil ||
			vm.call(ctx, dartProfileMethod, params, &profile) != nil {
			continue
		}
		if !logging.Enabled {
			params.Set("enabled", "true")
			if vm.call(ctx, dartLoggingMethod, params, nil) != nil {
				continue
			}
		}
		session := &dartIsolate{restore: !logging.Enabled, seen: make(map[string]bool)}
		if profile.Timestamp >= dartEpochMicros {
			session.since = profile.Timestamp
			session.firstStart = profile.Timestamp
		} else {
			for _, request := range profile.Requests {
				session.seen[request.ID] = true
			}
		}
		isolates[id] = session
	}
	for id := range isolates {
		if !live[id] {
			delete(isolates, id)
		}
	}
	if len(isolates) == 0 {
		return errors.New("Dart HTTP profiling is unavailable")
	}
	return nil
}

func (vm dartVMService) poll(ctx context.Context, config CaptureConfig, runID, isolateID string, isolate *dartIsolate) {
	params := url.Values{"isolateId": {isolateID}}
	if isolate.since > 0 {
		params.Set("updatedSince", strconv.FormatInt(isolate.since, 10))
	}
	var profile dartHTTPProfile
	if err := vm.call(ctx, dartProfileMethod, params, &profile); err != nil {
		return
	}
	if profile.Timestamp > isolate.since && isolate.since > 0 {
		isolate.since = profile.Timestamp
	}

	for _, request := range profile.Requests {
		if ctx.Err() != nil {
			return
		}
		if request.ID == "" || request.StartTime < isolate.firstStart || isolate.seen[request.ID] ||
			(!strings.HasPrefix(request.URI, "http://") && !strings.HasPrefix(request.URI, "https://")) {
			continue
		}
		_, seen := isolate.seen[request.ID]
		finished := request.Response.EndTime > 0 || request.Request.Error != "" || request.Response.Error != ""
		if seen && !finished {
			continue
		}
		isolate.seen[request.ID] = finished
		if finished {
			detailParams := url.Values{"isolateId": {isolateID}, "id": {request.ID}}
			var detail dartHTTPRequest
			if vm.call(ctx, "ext.dart.io.getHttpProfileRequest", detailParams, &detail) == nil {
				request.RequestBody = detail.RequestBody
				request.ResponseBody = detail.ResponseBody
			}
		}
		if ctx.Err() == nil && config.EmitEvent != nil {
			config.EmitEvent("networkCapture:requestReceived", map[string]interface{}{
				"deviceId": config.DeviceID,
				"request":  request.record(runID, config.PID, isolateID, finished, profile.Timestamp),
			})
		}
	}
}

func (vm dartVMService) call(ctx context.Context, method string, params url.Values, target interface{}) error {
	endpoint := vm.url
	endpoint.Path += method
	endpoint.RawQuery = params.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return errors.New("could not construct VM Service request")
	}
	response, err := vm.client.Do(request)
	if err != nil {
		// net/http errors can include the VM Service authentication path.
		return fmt.Errorf("%s transport failed", method)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("%s returned HTTP %d", method, response.StatusCode)
	}
	var reply struct {
		Result json.RawMessage `json:"result"`
		Error  json.RawMessage `json:"error"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 32<<20)).Decode(&reply); err != nil || len(reply.Error) > 0 || len(reply.Result) == 0 {
		return fmt.Errorf("%s returned an invalid result", method)
	}
	if target != nil {
		return json.Unmarshal(reply.Result, target)
	}
	return nil
}

func (r dartHTTPRequest) record(runID string, pid int, isolate string, finished bool, profileTime int64) map[string]interface{} {
	start := r.StartTime / 1000
	if r.StartTime < dartEpochMicros {
		// Older profilers report monotonic request times.
		start = time.Now().UnixMilli() - max(0, profileTime-r.StartTime)/1000
	}
	id := fmt.Sprintf("dart-%s-%d-%s-%s", runID, pid, isolate, r.ID)
	extra := map[string]interface{}{
		"uid": id, "captureRunId": runID, "captureSource": "Dart", "reqTime": start,
	}
	headers := func(values map[string][]string) map[string]string {
		result := make(map[string]string, len(values))
		for name, value := range values {
			result[name] = strings.Join(value, "\n")
		}
		return result
	}
	record := map[string]interface{}{
		"id": id, "url": r.URI, "fullUrl": r.URI, "method": r.Method, "timestamp": start,
		"direction": "request", "extra": extra, "requestHeaders": headers(r.Request.Headers),
	}
	if finished {
		end := max(r.EndTime, r.Response.EndTime)
		extra["respTime"] = start + max(0, end-r.StartTime)/1000
		if r.Response.Error != "" {
			extra["networkError"] = r.Response.Error
		} else if r.Request.Error != "" {
			extra["networkError"] = r.Request.Error
		}
		record["direction"] = "response"
		if r.Response.StatusCode > 0 {
			record["statusCode"] = r.Response.StatusCode
		}
		record["requestBody"] = dartBody(r.RequestBody, r.Request.Headers)
		record["responseBody"] = dartBody(r.ResponseBody, r.Response.Headers)
		record["responseHeaders"] = headers(r.Response.Headers)
	}
	return record
}

func dartBody(body []byte, headers map[string][]string) string {
	if len(body) == 0 {
		return ""
	}
	contentType := http.DetectContentType(body)
	for name, values := range headers {
		if strings.EqualFold(name, "Content-Type") && len(values) > 0 {
			if parsed, _, err := mime.ParseMediaType(values[0]); err == nil {
				contentType = parsed
			}
			break
		}
	}
	if utf8.Valid(body) && !strings.HasPrefix(contentType, "image/") {
		return string(body)
	}
	return "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(body)
}
